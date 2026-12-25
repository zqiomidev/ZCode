import { randomUUID } from "node:crypto";
import type { IServiceAccessor } from "@zcode/services";
import type {
  DesktopLocalApiBackend,
  DesktopLocalApiCancelSessionInput,
  DesktopLocalApiCreateSessionInput,
  DesktopLocalApiElicitationResponseInput,
  DesktopLocalApiGetSessionInput,
  DesktopLocalApiListSessionsInput,
  DesktopLocalApiPermissionResponseInput,
  DesktopLocalApiSendMessageInput,
  DesktopLocalApiSetModelInput,
} from "./contract.js";

export type WithDesktopLocalApiHostServices = <T>(
  work: (services: IServiceAccessor) => Promise<T>,
) => Promise<T>;

function workspaceScope(input: { workspacePath: string; workspaceIdentity?: string }) {
  return {
    workspacePath: input.workspacePath,
    ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
  };
}

function taskScope(input: {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  return {
    taskId: input.sessionId,
    ...workspaceScope(input),
  };
}

export function createDesktopLocalApiBackend(options: {
  withServices: WithDesktopLocalApiHostServices;
}): DesktopLocalApiBackend {
  const { withServices } = options;

  return {
    async listSessions(input: DesktopLocalApiListSessionsInput) {
      return withServices(async (services) => {
        const tasks = await services.zcodeTaskService.listTasks(workspaceScope(input));
        return input.limit !== undefined ? tasks.slice(0, input.limit) : tasks;
      });
    },

    async createSession(input: DesktopLocalApiCreateSessionInput) {
      return withServices(async (services) => {
        const taskService = services.zcodeTaskService;
        const task = await taskService.createTask({
          ...workspaceScope(input),
          // 无界面 API 创建空会话后会立即发送首条输入，需让 V4 输入接纳先持久化 session 主记录，
          // 否则 session_input 外键会先于 session 主记录写入而失败。
          deferPersistenceUntilFirstPrompt: true,
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.thoughtLevel ? { thoughtLevel: input.thoughtLevel } : {}),
        });
        const content = input.content?.trim();
        if (!content) {
          return { session: task };
        }
        const inputId = randomUUID();
        await taskService.sendPrompt({
          taskId: task.taskId,
          traceId: inputId,
          content,
          clientMode: "web-remote-replayable",
        });
        return { session: task, prompt: { inputId } };
      });
    },

    async getSession(input: DesktopLocalApiGetSessionInput) {
      return withServices(async (services) => {
        const taskService = services.zcodeTaskService;
        const scope = workspaceScope(input);
        const snapshot = await taskService.getTaskSnapshot({
          ...taskScope(input),
          clientMode: "web-remote-replayable",
          ...(input.messageLimit !== undefined ? { messageLimit: input.messageLimit } : {}),
        });
        if (!snapshot) return null;
        let running = false;
        try {
          const activeIds = await taskService.listActiveTaskIds(scope);
          running = activeIds.includes(input.sessionId);
        } catch {
          running = false;
        }
        return { session: snapshot, running };
      });
    },

    async sendMessage(input: DesktopLocalApiSendMessageInput) {
      return withServices(async (services) => {
        const taskService = services.zcodeTaskService;
        const target = taskScope(input);
        await taskService.resumeTask(target);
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
      await withServices(async (services) => {
        await services.zcodeTaskService.stopGeneration(taskScope(input));
      });
    },

    async setModel(input: DesktopLocalApiSetModelInput) {
      return withServices(async (services) => {
        const taskService = services.zcodeTaskService;
        const target = taskScope(input);
        await taskService.resumeTask(target);
        return taskService.setModel({
          taskId: input.sessionId,
          traceId: randomUUID(),
          modelSelection: input.modelSelection,
        });
      });
    },

    async respondPermission(input: DesktopLocalApiPermissionResponseInput) {
      return withServices(async (services) => {
        const taskService = services.zcodeTaskService;
        const snapshot = await taskService.getTaskSnapshot({
          ...taskScope(input),
          clientMode: "web-remote-replayable",
        });
        const request = snapshot?.runtime?.pendingPermissions?.find(
          (item) => item.requestId === input.requestId,
        );
        const option = request?.options.find((item) => item.optionId === input.optionId);
        if (!option) return false;
        return taskService.respondPermission({
          ...taskScope(input),
          requestId: input.requestId,
          optionId: input.optionId,
          response: option.response,
        });
      });
    },

    async respondElicitation(input: DesktopLocalApiElicitationResponseInput) {
      return withServices(async (services) => {
        return services.zcodeTaskService.respondElicitation({
          ...taskScope(input),
          requestId: input.requestId,
          action: input.action,
          ...(input.content ? { content: input.content } : {}),
          clientMode: "web-remote-replayable",
        });
      });
    },
  };
}
