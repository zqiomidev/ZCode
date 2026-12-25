/**
 * desktop-local-api 标准调用示例：外部客户端先带 Bearer token 调健康检查，再操作会话。
 */
import type { DesktopLocalApiBackend } from "./contract.js";

export async function exampleDesktopLocalApi(backend: DesktopLocalApiBackend): Promise<void> {
  const projects = await backend.listProjects();
  const targetProject = projects[0];
  if (!targetProject) return;
  const sessions = await backend.listSessions({ projectId: targetProject.projectId });
  if (sessions[0]) {
    await backend.getSession({
      projectId: targetProject.projectId,
      sessionId: sessions[0].taskId,
      messageLimit: 50,
    });
    await backend.setModel({
      projectId: targetProject.projectId,
      sessionId: sessions[0].taskId,
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });
    return;
  }
  const workspacePath = targetProject.workspacePath;
  if (!workspacePath) return;
  const created = await backend.createSession({
    projectId: targetProject.projectId,
    content: "Summarize the repository structure.",
    idempotencyKey: `example-${Date.now()}`,
  });
  await backend.getSession({
    projectId: targetProject.projectId,
    sessionId: created.session.taskId,
  });
  const automation = await backend.createAutomation({
    projectId: targetProject.projectId,
    title: "Repository check",
    prompt: "Check the repository status.",
    cronExpr: "*/5 * * * *",
    mode: "guarded",
  });
  await backend.getAutomation({
    projectId: targetProject.projectId,
    automationId: automation.automationId,
  });
  await backend.runAutomationNow({
    projectId: targetProject.projectId,
    automationId: automation.automationId,
  });
}
