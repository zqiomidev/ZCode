/**
 * desktop-local-api 标准调用示例：外部客户端先带 Bearer token 调健康检查，再操作会话。
 */
import type { DesktopLocalApiBackend } from "./contract.js";

export async function exampleDesktopLocalApi(
  backend: DesktopLocalApiBackend,
  workspacePath: string,
): Promise<void> {
  const sessions = await backend.listSessions({ workspacePath, limit: 20 });
  if (sessions[0]) {
    await backend.getSession({ workspacePath, sessionId: sessions[0].taskId });
    await backend.setModel({
      workspacePath,
      sessionId: sessions[0].taskId,
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });
    return;
  }
  const created = await backend.createSession({
    workspacePath,
    content: "Summarize the repository structure.",
  });
  await backend.getSession({ workspacePath, sessionId: created.session.taskId });
  const automation = await backend.createAutomation({
    workspacePath,
    title: "Repository check",
    prompt: "Check the repository status.",
    cronExpr: "*/5 * * * *",
    mode: "guarded",
  });
  await backend.getAutomation({ workspacePath, automationId: automation.automationId });
  await backend.runAutomationNow({ workspacePath, automationId: automation.automationId });
}
