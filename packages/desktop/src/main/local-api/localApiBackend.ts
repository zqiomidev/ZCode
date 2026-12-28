import { randomUUID } from "node:crypto";
import type {
  IServiceAccessor,
  IZCodeAgentService,
  VirtualProject as ServiceVirtualProject,
} from "@zcode/services";
import type {
  DesktopLocalApiAutomationIdInput,
  DesktopLocalApiBackend,
  DesktopLocalApiCancelSessionInput,
  DesktopLocalApiCreateAutomationInput,
  DesktopLocalApiCreateSessionInput,
  DesktopLocalApiDeleteAutomationRunInput,
  DesktopLocalApiElicitationResponseInput,
  DesktopLocalApiGetSessionInput,
  DesktopLocalApiGetSessionResult,
  DesktopLocalApiPermissionResponseInput,
  DesktopLocalApiSendMessageInput,
  DesktopLocalApiSessionState,
  DesktopLocalApiSessionSnapshot,
  DesktopLocalApiSetAutomationEnabledInput,
  DesktopLocalApiSetModelInput,
  DesktopLocalApiTaskMeta,
  DesktopLocalApiUpdateAutomationInput,
  LocalApiWorkspaceTarget,
  ResolvedLocalApiWorkspaceTarget,
} from "./contract.js";
import { LocalApiError } from "./localApiError.js";
import { mapLocalApiError } from "./localApiErrorMapping.js";
import {
  readLocalApiProjects,
  readTaskProjectIds,
  resolveLocalApiWorkspaceTarget,
  workspaceIdentityForProjectRoot,
} from "./localApiWorkspace.js";

export interface DesktopLocalApiHostServicesContext {
  workspaceIdentity?: string;
  workspacePath?: string;
  hostId?: string;
  projectId?: string;
}

export type WithDesktopLocalApiHostServices = <T>(
  work: (services: IServiceAccessor) => Promise<T>,
  context?: DesktopLocalApiHostServicesContext,
) => Promise<T>;

const LOCAL_API_CLIENT_ID = "desktop-local-api";

function workspaceScope(target: ResolvedLocalApiWorkspaceTarget) {
  return {
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };
}

function taskScope(target: ResolvedLocalApiWorkspaceTarget, sessionId: string) {
  return {
    taskId: sessionId,
    ...workspaceScope(target),
  };
}

async function findAutomation(
  agentService: IZCodeAgentService,
  target: ResolvedLocalApiWorkspaceTarget,
  input: DesktopLocalApiAutomationIdInput,
) {
  const automations = await agentService.listAutomations(workspaceScope(target));
  return automations.find((automation) => automation.automationId === input.automationId) ?? null;
}

function automationIdScope(
  target: ResolvedLocalApiWorkspaceTarget,
  input: DesktopLocalApiAutomationIdInput,
) {
  return {
    automationId: input.automationId,
    ...workspaceScope(target),
  };
}

function deriveSessionState(
  snapshot: DesktopLocalApiSessionSnapshot,
  activeIds: readonly string[],
  sessionId: string,
): { running: boolean; state: DesktopLocalApiSessionState } {
  const pendingPermissions = snapshot.runtime?.pendingPermissions?.length ?? 0;
  const pendingElicitations = snapshot.runtime?.pendingElicitations?.length ?? 0;
  const waitingForUser = pendingPermissions + pendingElicitations > 0;
  const active =
    activeIds.includes(sessionId) ||
    snapshot.meta?.status === "running" ||
    snapshot.runtime?.activeTurnKind !== undefined;
  const running = active || waitingForUser;
  const state: DesktopLocalApiSessionState = waitingForUser
    ? "waiting_for_user"
    : active
      ? "running"
      : snapshot.meta?.status === "error" || snapshot.meta?.lastError
        ? "error"
        : snapshot.meta?.status === "completed"
          ? "completed"
          : "idle";
  return { running, state };
}

function withProjectId(meta: DesktopLocalApiTaskMeta, projectId?: string): DesktopLocalApiTaskMeta {
  return projectId ? { ...meta, projectId } : meta;
}

export function createDesktopLocalApiBackend(options: {
  withServices: WithDesktopLocalApiHostServices;
}): DesktopLocalApiBackend {
  const { withServices } = options;

  async function withWorkspace<T>(
    input: LocalApiWorkspaceTarget,
    work: (services: IServiceAccessor, target: ResolvedLocalApiWorkspaceTarget) => Promise<T>,
    resolveOptions?: { allowRemote?: boolean },
  ): Promise<T> {
    return withServices(async (localServices) => {
      const target = await resolveLocalApiWorkspaceTarget(localServices, input, resolveOptions);
      if (target.hostId === "local") {
        return work(localServices, target);
      }
      const workspaceIdentity = target.workspaceIdentity;
      if (!workspaceIdentity) {
        throw new LocalApiError(
          503,
          "remote_workspace_unavailable",
          "Remote workspace is not connected.",
        );
      }
      try {
        // 远程 workspace 只复用当前窗口已连接的 remote logical session attachment，不新建连接。
        return await withServices((remoteServices) => work(remoteServices, target), {
          workspaceIdentity,
          workspacePath: target.workspacePath,
          hostId: target.hostId,
          ...(target.projectId ? { projectId: target.projectId } : {}),
        });
      } catch (error) {
        throw mapLocalApiError(error);
      }
    });
  }

  return {
    async listProjects() {
      return withServices(async (services) => {
        const records = await readLocalApiProjects(services);
        return records.map(({ project, connectionStatus }) => {
          const primary = project.roots.find((root) => root.isPrimary) ?? project.roots[0];
          const primaryIdentity = primary
            ? workspaceIdentityForProjectRoot(project, primary.rootPath)
            : undefined;
          return {
            projectId: project.id,
            name: project.name,
            hostId: project.hostId,
            pinned: project.pinned,
            workspacePath: primary?.rootPath ?? null,
            ...(primaryIdentity ? { workspaceIdentity: primaryIdentity } : {}),
            ...(connectionStatus ? { connectionStatus } : {}),
            ...(project.primaryRootStatus ? { primaryRootStatus: project.primaryRootStatus } : {}),
            roots: project.roots.map((root) => {
              const workspaceIdentity = workspaceIdentityForProjectRoot(project, root.rootPath);
              return {
                rootPath: root.rootPath,
                isPrimary: root.isPrimary,
                position: root.position,
                ...(workspaceIdentity ? { workspaceIdentity } : {}),
              };
            }),
          };
        });
      });
    },

    async listSessions(input) {
      return withWorkspace(input, async (services, target) => {
        const [tasks, projectIdByTask] = await Promise.all([
          services.zcodeTaskService.listTasks(workspaceScope(target)),
          readTaskProjectIds(services),
        ]);
        return tasks.map((task) =>
          withProjectId(task, projectIdByTask.get(task.taskId) ?? target.projectId),
        );
      });
    },

    async createSession(input: DesktopLocalApiCreateSessionInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        const idempotencyKey = input.idempotencyKey?.trim() || undefined;
        let task: Awaited<ReturnType<typeof taskService.createTask>>;
        try {
          task = await taskService.createTask({
            ...workspaceScope(target),
            ...(target.projectId ? { projectId: target.projectId } : {}),
            ...(idempotencyKey
              ? {
                  // 幂等键作为 V4 全局创建命令与 Host 创建回执的键；重试复用同一 sessionId。
                  v4Create: true,
                  creationCommand: {
                    clientId: LOCAL_API_CLIENT_ID,
                    commandId: idempotencyKey,
                  },
                }
              : {
                  // 无界面 API 创建空会话后会立即发送首条输入，需让 V4 输入接纳先持久化 session 主记录，
                  // 否则 session_input 外键会先于 session 主记录写入而失败。
                  deferPersistenceUntilFirstPrompt: true,
                }),
            ...(input.mode ? { mode: input.mode } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.thoughtLevel ? { thoughtLevel: input.thoughtLevel } : {}),
          });
        } catch (error) {
          // 远程 Host 创建会话必须有项目归属；缺少项目时返回 400，而不是被通用 404 映射吞掉。
          if (error instanceof Error && error.message.includes("project.remote-project-required")) {
            throw new LocalApiError(
              400,
              "invalid_request",
              "Remote workspace session creation requires a projectId.",
            );
          }
          throw error;
        }
        const session = withProjectId(task, target.projectId);
        const content = input.content?.trim();
        if (!content) {
          return { session };
        }
        const inputId = idempotencyKey ?? randomUUID();
        try {
          await taskService.sendPrompt({
            taskId: task.taskId,
            traceId: inputId,
            content,
            clientMode: "web-remote-replayable",
          });
        } catch (error) {
          // 会话已创建但首条输入未被接受时保留 sessionId，同时保留底层 400/409 等稳定错误语义。
          const mapped = mapLocalApiError(error);
          const details = { sessionId: task.taskId, inputId };
          if (mapped.status === 500) {
            throw new LocalApiError(
              500,
              "session_prompt_failed",
              "Session was created but the first prompt was not accepted.",
              details,
            );
          }
          throw new LocalApiError(mapped.status, mapped.code, mapped.message, details);
        }
        return { session, prompt: { inputId } };
      });
    },

    async getSession(input: DesktopLocalApiGetSessionInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        const scope = workspaceScope(target);
        const mappedProjectId = target.projectId
          ? Promise.resolve(undefined)
          : readTaskProjectIds(services).then((map) => map.get(input.sessionId));
        const [snapshot, projectIdFromTree] = await Promise.all([
          taskService.getTaskSnapshot({
            ...taskScope(target, input.sessionId),
            clientMode: "web-remote-replayable",
            ...(input.messageLimit !== undefined ? { messageLimit: input.messageLimit } : {}),
          }),
          mappedProjectId,
        ]);
        if (!snapshot) return null;
        const projectId = target.projectId ?? projectIdFromTree;
        const session = {
          ...snapshot,
          meta: withProjectId(snapshot.meta, projectId),
        } as DesktopLocalApiSessionSnapshot;
        let activeIds: string[] = [];
        try {
          activeIds = await taskService.listActiveTaskIds(scope);
        } catch {
          activeIds = [];
        }
        const { running, state } = deriveSessionState(session, activeIds, input.sessionId);
        return { session, running, state } satisfies DesktopLocalApiGetSessionResult;
      });
    },

    async sendMessage(input: DesktopLocalApiSendMessageInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        await taskService.resumeTask(taskScope(target, input.sessionId));
        const inputId = input.inputId ?? randomUUID();
        await taskService.sendPrompt({
          taskId: input.sessionId,
          traceId: inputId,
          content: input.content,
          clientMode: "web-remote-replayable",
        });
        return { sessionId: input.sessionId, inputId };
      });
    },

    async cancelSession(input: DesktopLocalApiCancelSessionInput) {
      await withWorkspace(input, async (services, target) => {
        const scope = taskScope(target, input.sessionId);
        // 冷会话直接发送 stop 会在 CommandInbox 命中 sessionNotFound；先恢复校验存在性再停止。
        await services.zcodeTaskService.resumeTask(scope);
        await services.zcodeTaskService.stopGeneration(scope);
      });
    },

    async setModel(input: DesktopLocalApiSetModelInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        await taskService.resumeTask(taskScope(target, input.sessionId));
        return taskService.setModel({
          taskId: input.sessionId,
          traceId: randomUUID(),
          modelSelection: input.modelSelection,
        });
      });
    },

    async respondPermission(input: DesktopLocalApiPermissionResponseInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        const scope = taskScope(target, input.sessionId);
        const snapshot = await taskService.getTaskSnapshot({
          ...scope,
          clientMode: "web-remote-replayable",
        });
        if (!snapshot) {
          throw new LocalApiError(
            404,
            "session_not_found",
            `Session not found: ${input.sessionId}`,
          );
        }
        const request = snapshot.runtime?.pendingPermissions?.find(
          (item) => item.requestId === input.requestId,
        );
        const option = request?.options.find((item) => item.optionId === input.optionId);
        if (!option) return false;
        return taskService.respondPermission({
          ...scope,
          requestId: input.requestId,
          optionId: input.optionId,
          response: option.response,
        });
      });
    },

    async respondElicitation(input: DesktopLocalApiElicitationResponseInput) {
      return withWorkspace(input, async (services, target) => {
        const taskService = services.zcodeTaskService;
        const scope = taskScope(target, input.sessionId);
        const snapshot = await taskService.getTaskSnapshot({
          ...scope,
          clientMode: "web-remote-replayable",
        });
        if (!snapshot) {
          throw new LocalApiError(
            404,
            "session_not_found",
            `Session not found: ${input.sessionId}`,
          );
        }
        // 与权限回执保持一致：只有当前快照确实挂起该请求才提交；避免 CLI 幂等 no-op 把已结束提问伪装成 200。
        const pending = snapshot.runtime?.pendingElicitations?.find(
          (item) => item.requestId === input.requestId,
        );
        if (!pending) return false;
        return taskService.respondElicitation({
          ...scope,
          requestId: input.requestId,
          action: input.action,
          ...(input.content ? { content: input.content } : {}),
          clientMode: "web-remote-replayable",
        });
      });
    },

    async listAutomations(input) {
      return withWorkspace(
        input,
        async (services, target) =>
          services.zcodeAgentService.listAutomations(workspaceScope(target)),
        { allowRemote: false },
      );
    },

    async getAutomation(input) {
      return withWorkspace(
        input,
        async (services, target) => findAutomation(services.zcodeAgentService, target, input),
        { allowRemote: false },
      );
    },

    async createAutomation(input: DesktopLocalApiCreateAutomationInput) {
      return withWorkspace(
        input,
        async (services, target) => {
          const recurring =
            input.recurring ?? (input.relativeDelayMinutes !== undefined ? false : undefined);
          return services.zcodeAgentService.createAutomation({
            ...workspaceScope(target),
            ...(target.projectId ? { projectId: target.projectId } : {}),
            title: input.title,
            cronExpr: input.cronExpr,
            prompt: input.prompt,
            ...(input.relativeDelayMinutes !== undefined
              ? { relativeDelayMinutes: input.relativeDelayMinutes }
              : {}),
            ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
            ...(input.mode ? { mode: input.mode } : {}),
            ...(recurring !== undefined ? { recurring } : {}),
            ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
            ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
            ...(input.scheduleRule ? { scheduleRule: input.scheduleRule } : {}),
          });
        },
        { allowRemote: false },
      );
    },

    async updateAutomation(input: DesktopLocalApiUpdateAutomationInput) {
      return withWorkspace(
        input,
        async (services, target) =>
          services.zcodeAgentService.updateAutomation({
            ...workspaceScope(target),
            automationId: input.automationId,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.cronExpr !== undefined ? { cronExpr: input.cronExpr } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
            ...(input.mode !== undefined ? { mode: input.mode } : {}),
            ...(input.recurring !== undefined ? { recurring: input.recurring } : {}),
            ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
            ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
            ...(input.scheduleRule !== undefined ? { scheduleRule: input.scheduleRule } : {}),
            ...(input.scheduleEditedByUser !== undefined
              ? { scheduleEditedByUser: input.scheduleEditedByUser }
              : {}),
          }),
        { allowRemote: false },
      );
    },

    async deleteAutomation(input) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          if (!(await findAutomation(agentService, target, input))) return false;
          await agentService.deleteAutomation(automationIdScope(target, input));
          return true;
        },
        { allowRemote: false },
      );
    },

    async setAutomationEnabled(input: DesktopLocalApiSetAutomationEnabledInput) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          if (!(await findAutomation(agentService, target, input))) return false;
          await agentService.setAutomationEnabled({
            ...automationIdScope(target, input),
            enabled: input.enabled,
          });
          return true;
        },
        { allowRemote: false },
      );
    },

    async restartAutomation(input: DesktopLocalApiAutomationIdInput) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          const existing = await findAutomation(agentService, target, input);
          if (!existing) return "not_found";
          // 只有 failed 状态可恢复；旧实现把 active/completed 静默当成功，会让调用方误以为已重排。
          if (existing.lifecycleStatus !== "failed") return "not_failed";
          await agentService.restartAutomation(automationIdScope(target, input));
          return "restarted";
        },
        { allowRemote: false },
      );
    },

    async runAutomationNow(input) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          if (!(await findAutomation(agentService, target, input))) return null;
          return agentService.runAutomationNow(automationIdScope(target, input));
        },
        { allowRemote: false },
      );
    },

    async listAutomationRuns(input) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          if (!(await findAutomation(agentService, target, input))) return null;
          return agentService.listAutomationRuns(automationIdScope(target, input));
        },
        { allowRemote: false },
      );
    },

    async deleteAutomationRun(input: DesktopLocalApiDeleteAutomationRunInput) {
      return withWorkspace(
        input,
        async (services, target) => {
          const agentService = services.zcodeAgentService;
          if (!(await findAutomation(agentService, target, input))) return false;
          const runs = await agentService.listAutomationRuns(automationIdScope(target, input));
          if (!runs.some((run) => run.runId === input.runId)) return false;
          await agentService.deleteAutomationRun({
            ...workspaceScope(target),
            runId: input.runId,
          });
          return true;
        },
        { allowRemote: false },
      );
    },
  };
}
