import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRemoteHostWorkspaceIdentity } from "@zcode/shared";
import type { IServiceAccessor } from "@zcode/services";
import type { DesktopLocalApiBackend } from "@desktop/main/local-api/index.js";
import {
  createDesktopLocalApiBackend,
  isLoopbackOrPrivateAddress,
  loadOrCreateLocalApiConfig,
  startDesktopLocalApi,
  startLocalApiServer,
} from "@desktop/main/local-api/index.js";

const TEST_TOKEN = "test-token-0123456789abcdef";
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createFakeBackend() {
  const listSessions = vi.fn<DesktopLocalApiBackend["listSessions"]>(async () => []);
  const listProjects = vi.fn<DesktopLocalApiBackend["listProjects"]>(async () => []);
  const createSession = vi.fn<DesktopLocalApiBackend["createSession"]>(
    async () => ({ session: { taskId: "s1", title: "Session" } }) as never,
  );
  const getSession = vi.fn<DesktopLocalApiBackend["getSession"]>(
    async () => ({ session: { meta: { taskId: "s1" } }, running: false }) as never,
  );
  const sendMessage = vi.fn<DesktopLocalApiBackend["sendMessage"]>(async () => ({
    sessionId: "s1",
    inputId: "i1",
  }));
  const cancelSession = vi.fn<DesktopLocalApiBackend["cancelSession"]>(async () => {});
  const setModel = vi.fn<DesktopLocalApiBackend["setModel"]>(async () => []);
  const respondPermission = vi.fn<DesktopLocalApiBackend["respondPermission"]>(async () => true);
  const respondElicitation = vi.fn<DesktopLocalApiBackend["respondElicitation"]>(async () => true);
  const listAutomations = vi.fn<DesktopLocalApiBackend["listAutomations"]>(async () => []);
  const getAutomation = vi.fn<DesktopLocalApiBackend["getAutomation"]>(
    async () => ({ automationId: "a1", title: "Job" }) as never,
  );
  const createAutomation = vi.fn<DesktopLocalApiBackend["createAutomation"]>(
    async () => ({ automationId: "a1", title: "Job" }) as never,
  );
  const updateAutomation = vi.fn<DesktopLocalApiBackend["updateAutomation"]>(
    async () => ({ automationId: "a1", title: "Updated" }) as never,
  );
  const deleteAutomation = vi.fn<DesktopLocalApiBackend["deleteAutomation"]>(async () => true);
  const setAutomationEnabled = vi.fn<DesktopLocalApiBackend["setAutomationEnabled"]>(
    async () => true,
  );
  const restartAutomation = vi.fn<DesktopLocalApiBackend["restartAutomation"]>(
    async () => "restarted" as const,
  );
  const runAutomationNow = vi.fn<DesktopLocalApiBackend["runAutomationNow"]>(async () => ({
    status: "queued" as const,
    runId: "a1:manual:run-1",
    sessionId: "s1",
  }));
  const listAutomationRuns = vi.fn<DesktopLocalApiBackend["listAutomationRuns"]>(async () => []);
  const deleteAutomationRun = vi.fn<DesktopLocalApiBackend["deleteAutomationRun"]>(
    async () => true,
  );
  return {
    backend: {
      listSessions,
      listProjects,
      createSession,
      getSession,
      sendMessage,
      cancelSession,
      setModel,
      respondPermission,
      respondElicitation,
      listAutomations,
      getAutomation,
      createAutomation,
      updateAutomation,
      deleteAutomation,
      setAutomationEnabled,
      restartAutomation,
      runAutomationNow,
      listAutomationRuns,
      deleteAutomationRun,
    } satisfies DesktopLocalApiBackend,
    mocks: {
      listSessions,
      listProjects,
      createSession,
      getSession,
      sendMessage,
      cancelSession,
      setModel,
      respondPermission,
      respondElicitation,
      listAutomations,
      getAutomation,
      createAutomation,
      updateAutomation,
      deleteAutomation,
      setAutomationEnabled,
      restartAutomation,
      runAutomationNow,
      listAutomationRuns,
      deleteAutomationRun,
    },
  };
}

async function startServer(backend: DesktopLocalApiBackend) {
  const handle = await startLocalApiServer({
    config: { enabled: true, host: "127.0.0.1", port: 0, token: TEST_TOKEN },
    backend,
    version: "0.0.0-test",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  cleanups.push(() => handle.close());
  return handle;
}

function authHeaders(token = TEST_TOKEN): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

describe("desktop local API config and address policy", () => {
  it("creates an enabled loopback config with a persistent token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-local-api-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const first = await loadOrCreateLocalApiConfig({ configDir: dir, env: {}, logger });
    expect(first.enabled).toBe(true);
    expect(first.host).toBe("127.0.0.1");
    expect(first.port).toBe(0);
    expect(first.token.length).toBeGreaterThanOrEqual(32);

    const second = await loadOrCreateLocalApiConfig({ configDir: dir, env: {}, logger });
    expect(second.token).toBe(first.token);
    const stored = JSON.parse(await readFile(join(dir, "local-api.json"), "utf8"));
    expect(stored.token).toBe(first.token);
  });

  it("supports env overrides and disables cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-local-api-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const disabled = await loadOrCreateLocalApiConfig({
      configDir: dir,
      env: { ZCODE_LOCAL_API_ENABLED: "0" },
      logger,
    });
    expect(disabled.enabled).toBe(false);

    const overridden = await loadOrCreateLocalApiConfig({
      configDir: dir,
      env: {
        ZCODE_LOCAL_API_HOST: "127.0.0.1",
        ZCODE_LOCAL_API_PORT: "41234",
        ZCODE_LOCAL_API_TOKEN: "custom-token-0123456789",
      },
      logger,
    });
    expect(overridden).toMatchObject({
      enabled: true,
      host: "127.0.0.1",
      port: 41234,
      token: "custom-token-0123456789",
    });

    await expect(
      loadOrCreateLocalApiConfig({
        configDir: dir,
        env: { ZCODE_LOCAL_API_HOST: "8.8.8.8" },
        logger,
      }),
    ).rejects.toThrow(/not loopback\/private/);
  });

  it("allows only loopback and private network addresses", () => {
    expect(isLoopbackOrPrivateAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackOrPrivateAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackOrPrivateAddress("::1")).toBe(true);
    expect(isLoopbackOrPrivateAddress("10.0.0.5")).toBe(true);
    expect(isLoopbackOrPrivateAddress("172.16.0.1")).toBe(true);
    expect(isLoopbackOrPrivateAddress("172.31.255.255")).toBe(true);
    expect(isLoopbackOrPrivateAddress("192.168.1.20")).toBe(true);
    expect(isLoopbackOrPrivateAddress("fd00::1")).toBe(true);
    expect(isLoopbackOrPrivateAddress("8.8.8.8")).toBe(false);
    expect(isLoopbackOrPrivateAddress("172.32.0.1")).toBe(false);
    expect(isLoopbackOrPrivateAddress("example.com")).toBe(false);
    expect(isLoopbackOrPrivateAddress(undefined)).toBe(false);
  });
});

describe("desktop local API HTTP server", () => {
  it("auto-starts from config, writes runtime info, and cleans it on close", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-local-api-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const handle = await startDesktopLocalApi({
      configDir: dir,
      env: { ZCODE_LOCAL_API_TOKEN: TEST_TOKEN, ZCODE_LOCAL_API_PORT: "0" },
      version: "0.0.0-test",
      logger,
      acquireHostPort: async () => {
        throw new Error("desktop host unavailable: not used");
      },
    });
    expect(handle).not.toBeNull();
    const runtime = JSON.parse(await readFile(join(dir, "local-api.runtime.json"), "utf8"));
    expect(runtime).toMatchObject({
      host: "127.0.0.1",
      port: handle?.port,
      url: handle?.url,
    });
    const response = await fetch(`${handle?.url}/v1/health`, {
      headers: authHeaders(),
    });
    expect(response.status).toBe(200);
    await handle?.close();
    await expect(readFile(join(dir, "local-api.runtime.json"), "utf8")).rejects.toThrow();
  });

  it("returns null when disabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-local-api-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const handle = await startDesktopLocalApi({
      configDir: dir,
      env: { ZCODE_LOCAL_API_ENABLED: "0" },
      version: "0.0.0-test",
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      acquireHostPort: async () => {
        throw new Error("not used");
      },
    });
    expect(handle).toBeNull();
  });

  it("requires a bearer header on 127.0.0.1 and rejects query tokens", async () => {
    const { backend } = createFakeBackend();
    const handle = await startServer(backend);
    const url = `${handle.url}/v1/health`;

    const missing = await fetch(url);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");

    const wrong = await fetch(url, { headers: authHeaders("wrong-token") });
    expect(wrong.status).toBe(401);

    const query = await fetch(`${url}?token=${encodeURIComponent(TEST_TOKEN)}`);
    expect(query.status).toBe(401);

    const ok = await fetch(url, { headers: authHeaders() });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      ok: true,
      service: "zcode-desktop-local-api",
      version: "0.0.0-test",
    });
  });

  it("proxies session list/create/get/send/cancel routes", async () => {
    const { backend, mocks } = createFakeBackend();
    const handle = await startServer(backend);
    const base = handle.url;

    const list = await fetch(
      `${base}/v1/sessions?workspacePath=${encodeURIComponent("/workspace")}&limit=5`,
      { headers: authHeaders() },
    );
    expect(list.status).toBe(200);
    expect(mocks.listSessions).toHaveBeenCalledWith({ workspacePath: "/workspace" });

    const remoteIdentity = "remote:wsl:Ubuntu:/home/dev/app";
    const remoteList = await fetch(
      `${base}/v1/sessions?workspaceIdentity=${encodeURIComponent(remoteIdentity)}`,
      { headers: authHeaders() },
    );
    expect(remoteList.status).toBe(200);
    expect(mocks.listSessions).toHaveBeenLastCalledWith({ workspaceIdentity: remoteIdentity });

    const create = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        mode: "build",
        content: "hello",
      }),
    });
    expect(create.status).toBe(201);
    expect(mocks.createSession).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      mode: "build",
      content: "hello",
    });

    const invalidMode = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ workspacePath: "/workspace", mode: "not-a-mode" }),
    });
    expect(invalidMode.status).toBe(400);

    const read = await fetch(
      `${base}/v1/sessions/s1?workspacePath=${encodeURIComponent("/workspace")}&messageLimit=10`,
      { headers: authHeaders() },
    );
    expect(read.status).toBe(200);
    expect(mocks.getSession).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
      messageLimit: 10,
    });

    mocks.getSession.mockResolvedValueOnce(null);
    const missing = await fetch(
      `${base}/v1/sessions/missing?workspacePath=${encodeURIComponent("/workspace")}`,
      { headers: authHeaders() },
    );
    expect(missing.status).toBe(404);

    const send = await fetch(`${base}/v1/sessions/s1/messages`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        content: "continue",
        inputId: "custom-input",
      }),
    });
    expect(send.status).toBe(202);
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
      content: "continue",
      inputId: "custom-input",
    });
    expect(await send.json()).toEqual({
      sessionId: "s1",
      inputId: "i1",
      accepted: true,
    });

    const cancel = await fetch(`${base}/v1/sessions/s1/cancel`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ workspacePath: "/workspace" }),
    });
    expect(cancel.status).toBe(200);
    expect(mocks.cancelSession).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
    });

    const model = await fetch(`${base}/v1/sessions/s1/model`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        model: "zai-standard-api/GLM-5.4$max",
      }),
    });
    expect(model.status).toBe(200);
    expect(mocks.setModel).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });

    const ambiguousModel = await fetch(`${base}/v1/sessions/s1/model`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        model: "zai-standard-api/GLM-5.4",
        modelSelection: { providerId: "zai-standard-api", modelId: "GLM-5.4" },
      }),
    });
    expect(ambiguousModel.status).toBe(400);

    const unknown = await fetch(`${base}/v1/nope`, { headers: authHeaders() });
    expect(unknown.status).toBe(404);
    const wrongMethod = await fetch(`${base}/v1/health`, {
      method: "POST",
      headers: authHeaders(),
    });
    expect(wrongMethod.status).toBe(405);

    const permission = await fetch(`${base}/v1/sessions/s1/permissions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        requestId: "req-1",
        optionId: "allow_once",
      }),
    });
    expect(permission.status).toBe(200);
    expect(mocks.respondPermission).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
      requestId: "req-1",
      optionId: "allow_once",
    });

    mocks.respondPermission.mockResolvedValueOnce(false);
    const permissionMissing = await fetch(`${base}/v1/sessions/s1/permissions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        requestId: "missing",
        optionId: "allow_once",
      }),
    });
    expect(permissionMissing.status).toBe(409);

    const elicitation = await fetch(`${base}/v1/sessions/s1/elicitations`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        requestId: "ask-1",
        action: "accept",
        content: { answer: "yes" },
      }),
    });
    expect(elicitation.status).toBe(200);
    expect(mocks.respondElicitation).toHaveBeenCalledWith({
      sessionId: "s1",
      workspacePath: "/workspace",
      requestId: "ask-1",
      action: "accept",
      content: { answer: "yes" },
    });
    const invalidContent = await fetch(`${base}/v1/sessions/s1/elicitations`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        workspacePath: "/workspace",
        requestId: "ask-1",
        action: "accept",
        content: { answers: { q: "a" }, unexpected: true },
      }),
    });
    expect(invalidContent.status).toBe(400);
    expect(mocks.respondElicitation).toHaveBeenCalledTimes(1);
  });

  it("proxies automation management routes", async () => {
    const { backend, mocks } = createFakeBackend();
    const handle = await startServer(backend);
    const base = handle.url;
    const jsonHeaders = { ...authHeaders(), "content-type": "application/json" };

    const list = await fetch(`${base}/v1/automations?workspacePath=/workspace`, {
      headers: authHeaders(),
    });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ automations: [] });
    expect(mocks.listAutomations).toHaveBeenCalledWith({ workspacePath: "/workspace" });

    const created = await fetch(`${base}/v1/automations`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        workspacePath: "/workspace",
        title: "Nightly check",
        prompt: "Check repository status",
        relativeDelayMinutes: 5,
        model: "zai-standard-api/GLM-5.4$max",
        mode: "guarded",
      }),
    });
    expect(created.status).toBe(201);
    expect(mocks.createAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      title: "Nightly check",
      prompt: "Check repository status",
      cronExpr: "0 0 * * *",
      relativeDelayMinutes: 5,
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
      mode: "guarded",
      recurring: false,
    });

    const invalidCreate = await fetch(`${base}/v1/automations`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace", title: "x", prompt: "y" }),
    });
    expect(invalidCreate.status).toBe(400);

    const got = await fetch(`${base}/v1/automations/a1?workspacePath=/workspace`, {
      headers: authHeaders(),
    });
    expect(got.status).toBe(200);
    expect(mocks.getAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
    });

    mocks.getAutomation.mockResolvedValueOnce(null);
    const missing = await fetch(`${base}/v1/automations/missing?workspacePath=/workspace`, {
      headers: authHeaders(),
    });
    expect(missing.status).toBe(404);

    const updated = await fetch(`${base}/v1/automations/a1`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({
        workspacePath: "/workspace",
        title: "Updated",
        modelSelection: null,
        mode: null,
        maxRuns: null,
        scheduleRule: null,
      }),
    });
    expect(updated.status).toBe(200);
    expect(mocks.updateAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
      title: "Updated",
      modelSelection: null,
      mode: null,
      maxRuns: null,
      scheduleRule: null,
    });

    const emptyUpdate = await fetch(`${base}/v1/automations/a1`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace" }),
    });
    expect(emptyUpdate.status).toBe(400);

    const enabled = await fetch(`${base}/v1/automations/a1/enabled`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace", enabled: false }),
    });
    expect(enabled.status).toBe(200);
    expect(mocks.setAutomationEnabled).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
      enabled: false,
    });

    const restarted = await fetch(`${base}/v1/automations/a1/restart`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace" }),
    });
    expect(restarted.status).toBe(200);
    expect(mocks.restartAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
    });

    const run = await fetch(`${base}/v1/automations/a1/run`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace" }),
    });
    expect(run.status).toBe(200);
    expect(await run.json()).toEqual({
      ok: true,
      automationId: "a1",
      status: "queued",
      runId: "a1:manual:run-1",
      sessionId: "s1",
    });

    mocks.restartAutomation.mockResolvedValueOnce("not_failed");
    const notFailedRestart = await fetch(`${base}/v1/automations/a1/restart`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace" }),
    });
    expect(notFailedRestart.status).toBe(409);
    expect((await notFailedRestart.json()).error.code).toBe("automation_not_failed");

    const runs = await fetch(`${base}/v1/automations/a1/runs?workspacePath=/workspace`, {
      headers: authHeaders(),
    });
    expect(runs.status).toBe(200);
    expect(mocks.listAutomationRuns).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
    });

    const deletedRun = await fetch(
      `${base}/v1/automations/a1/runs/auto-1%3Amanual%3A1?workspacePath=/workspace`,
      { method: "DELETE", headers: authHeaders() },
    );
    expect(deletedRun.status).toBe(200);
    expect(mocks.deleteAutomationRun).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
      runId: "auto-1:manual:1",
    });

    const deleted = await fetch(`${base}/v1/automations/a1?workspacePath=/workspace`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    expect(deleted.status).toBe(200);
    expect(mocks.deleteAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "a1",
    });
  });

  it("rejects unknown fields, invalid pagination, and maps service errors safely", async () => {
    const { backend, mocks } = createFakeBackend();
    const handle = await startServer(backend);
    const base = handle.url;
    const jsonHeaders = { ...authHeaders(), "content-type": "application/json" };

    const unknownField = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ workspacePath: "/workspace", unexpected: true }),
    });
    expect(unknownField.status).toBe(400);
    expect((await unknownField.json()).error.code).toBe("invalid_request");

    const invalidLimit = await fetch(`${base}/v1/sessions?workspacePath=/workspace&limit=9999`, {
      headers: authHeaders(),
    });
    expect(invalidLimit.status).toBe(400);

    const invalidCursor = await fetch(`${base}/v1/projects?cursor=not-a-cursor`, {
      headers: authHeaders(),
    });
    expect(invalidCursor.status).toBe(400);

    mocks.getSession.mockRejectedValueOnce(new Error("project.session-lineage-invalid"));
    const missing = await fetch(
      `${base}/v1/sessions/missing?workspacePath=${encodeURIComponent("/workspace")}`,
      { headers: authHeaders() },
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("session_not_found");

    mocks.getSession.mockRejectedValueOnce(new Error("project.remote-project-required"));
    const missingRemote = await fetch(
      `${base}/v1/sessions/missing-remote?workspacePath=${encodeURIComponent("/workspace")}`,
      { headers: authHeaders() },
    );
    expect(missingRemote.status).toBe(404);
    expect((await missingRemote.json()).error.code).toBe("session_not_found");

    mocks.getSession.mockRejectedValueOnce(
      Object.assign(new Error("Remote workspace is not connected."), {
        code: "REMOTE_WORKSPACE_UNAVAILABLE",
      }),
    );
    const remoteUnavailable = await fetch(
      `${base}/v1/sessions/s1?workspacePath=${encodeURIComponent("/workspace")}`,
      { headers: authHeaders() },
    );
    expect(remoteUnavailable.status).toBe(503);
    expect((await remoteUnavailable.json()).error.code).toBe("remote_workspace_unavailable");

    mocks.getSession.mockRejectedValueOnce(new Error("sensitive internal stack detail"));
    const internal = await fetch(
      `${base}/v1/sessions/s1?workspacePath=${encodeURIComponent("/workspace")}`,
      { headers: authHeaders() },
    );
    expect(internal.status).toBe(500);
    const internalBody = await internal.json();
    expect(internalBody).toEqual({
      error: { code: "internal_error", message: "Internal server error." },
    });

    mocks.listSessions.mockResolvedValue([
      { taskId: "t1" },
      { taskId: "t2" },
      { taskId: "t3" },
    ] as never);
    const firstPage = await fetch(`${base}/v1/sessions?workspacePath=/workspace&limit=2`, {
      headers: authHeaders(),
    });
    const firstBody = await firstPage.json();
    expect(firstBody.sessions).toEqual([{ taskId: "t1" }, { taskId: "t2" }]);
    expect(firstBody.nextCursor).toBeTruthy();
    const secondPage = await fetch(
      `${base}/v1/sessions?workspacePath=/workspace&limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
      { headers: authHeaders() },
    );
    const secondBody = await secondPage.json();
    expect(secondBody).toEqual({ sessions: [{ taskId: "t3" }] });
  });

  it("accepts projectId selectors and long-polls running sessions", async () => {
    const { backend, mocks } = createFakeBackend();
    const handle = await startServer(backend);
    const base = handle.url;

    const list = await fetch(`${base}/v1/sessions?projectId=proj-1&limit=10`, {
      headers: authHeaders(),
    });
    expect(list.status).toBe(200);
    expect(mocks.listSessions).toHaveBeenCalledWith({ projectId: "proj-1" });

    mocks.getSession
      .mockResolvedValueOnce({
        session: { meta: { taskId: "s1" } },
        running: true,
        state: "running",
      } as never)
      .mockResolvedValueOnce({
        session: { meta: { taskId: "s1" } },
        running: false,
        state: "completed",
      } as never);
    const read = await fetch(`${base}/v1/sessions/s1?projectId=proj-1&waitMs=2000`, {
      headers: authHeaders(),
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      running: false,
      state: "completed",
    });
    expect(mocks.getSession).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid JSON and oversized bodies", async () => {
    const { backend } = createFakeBackend();
    const handle = await startServer(backend);
    const base = handle.url;

    const invalidJson = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: "{",
    });
    expect(invalidJson.status).toBe(400);

    const oversize = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ workspacePath: "/w", content: "x".repeat(1024 * 1024 + 1) }),
    });
    expect(oversize.status).toBe(413);
  });
});

describe("desktop local API backend", () => {
  function createFakeServices() {
    const calls: string[] = [];
    const taskService = {
      createTask: vi.fn(async () => {
        calls.push("createTask");
        return { taskId: "task-1", title: "New" };
      }),
      listTasks: vi.fn(async () => [{ taskId: "task-1" }, { taskId: "task-2" }]),
      resumeTask: vi.fn(async () => {
        calls.push("resumeTask");
        return { taskId: "task-1" };
      }),
      getTaskSnapshot: vi.fn(async () => ({
        meta: { taskId: "task-1" },
        messages: [],
        runtime: {
          pendingPermissions: [
            {
              requestId: "req-1",
              options: [
                {
                  optionId: "allow_once",
                  response: { decision: "allow" },
                },
              ],
            },
          ],
          pendingElicitations: [{ requestId: "ask-1" }],
        },
      })),
      listActiveTaskIds: vi.fn(async () => ["task-1"]),
      sendPrompt: vi.fn(async () => {
        calls.push("sendPrompt");
      }),
      stopGeneration: vi.fn(async () => {
        calls.push("stopGeneration");
      }),
      setModel: vi.fn(async () => {
        calls.push("setModel");
        return [{ id: "model", currentValue: "zai-standard-api/GLM-5.4" }];
      }),
      respondPermission: vi.fn(async () => true),
      respondElicitation: vi.fn(async () => true),
    };
    const agentService = {
      listAutomations: vi.fn(async () => [] as Array<{ automationId: string }>),
      createAutomation: vi.fn(async () => ({ automationId: "auto-1" })),
      updateAutomation: vi.fn(async () => ({ automationId: "auto-1" })),
      deleteAutomation: vi.fn(async () => {}),
      setAutomationEnabled: vi.fn(async () => {}),
      restartAutomation: vi.fn(async () => {}),
      runAutomationNow: vi.fn(async () => ({ status: "queued" as const })),
      listAutomationRuns: vi.fn(async () => [{ runId: "auto-1:manual:run-1" }]),
      deleteAutomationRun: vi.fn(async () => {}),
    };
    return {
      calls,
      services: {
        zcodeTaskService: taskService,
        zcodeAgentService: agentService,
      } as unknown as IServiceAccessor,
      taskService,
      agentService,
    };
  }

  function createBackend(services: IServiceAccessor) {
    return createDesktopLocalApiBackend({
      withServices: async (work) => work(services),
    });
  }

  it("creates sessions and optionally sends the first prompt", async () => {
    const { services, taskService } = createFakeServices();
    const backend = createBackend(services);

    const empty = await backend.createSession({ workspacePath: "/workspace", mode: "guarded" });
    expect(empty).toEqual({ session: { taskId: "task-1", title: "New" } });
    expect(taskService.createTask).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      deferPersistenceUntilFirstPrompt: true,
      mode: "guarded",
    });

    const withPrompt = await backend.createSession({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      content: "run tests",
    });
    expect(withPrompt.prompt?.inputId).toBeTruthy();
    expect(taskService.createTask).toHaveBeenLastCalledWith({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      deferPersistenceUntilFirstPrompt: true,
    });
    expect(taskService.sendPrompt).toHaveBeenLastCalledWith({
      taskId: "task-1",
      traceId: withPrompt.prompt?.inputId,
      content: "run tests",
      clientMode: "web-remote-replayable",
    });
  });

  it("resumes before sending a message to an existing session", async () => {
    const { services, taskService, calls } = createFakeServices();
    const backend = createBackend(services);

    const result = await backend.sendMessage({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      sessionId: "task-1",
      content: "next step",
      inputId: "input-1",
    });

    expect(result).toEqual({ sessionId: "task-1", inputId: "input-1" });
    expect(calls).toEqual(["resumeTask", "sendPrompt"]);
    expect(taskService.resumeTask).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
    });
    expect(taskService.sendPrompt).toHaveBeenCalledWith({
      taskId: "task-1",
      traceId: "input-1",
      content: "next step",
      clientMode: "web-remote-replayable",
    });
  });

  it("resumes before switching model and returns authoritative config options", async () => {
    const { services, taskService, calls } = createFakeServices();
    const backend = createBackend(services);

    const configOptions = await backend.setModel({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      sessionId: "task-1",
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });

    expect(configOptions).toEqual([{ id: "model", currentValue: "zai-standard-api/GLM-5.4" }]);
    expect(calls).toEqual(["resumeTask", "setModel"]);
    expect(taskService.resumeTask).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
    });
    expect(taskService.setModel).toHaveBeenCalledWith({
      taskId: "task-1",
      traceId: expect.any(String),
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });
  });

  it("reads snapshots with running state and cancels generation", async () => {
    const { services, taskService } = createFakeServices();
    const backend = createBackend(services);

    const result = await backend.getSession({
      workspacePath: "/workspace",
      sessionId: "task-1",
      messageLimit: 20,
    });
    expect(result).toEqual({
      session: {
        meta: { taskId: "task-1" },
        messages: [],
        runtime: {
          pendingPermissions: [
            {
              requestId: "req-1",
              options: [{ optionId: "allow_once", response: { decision: "allow" } }],
            },
          ],
          pendingElicitations: [{ requestId: "ask-1" }],
        },
      },
      running: true,
      state: "waiting_for_user",
    });
    expect(taskService.getTaskSnapshot).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      clientMode: "web-remote-replayable",
      messageLimit: 20,
    });

    taskService.getTaskSnapshot.mockResolvedValueOnce({
      meta: { taskId: "task-1" },
      messages: [],
      runtime: { pendingPermissions: [], pendingElicitations: [] },
    });
    taskService.listActiveTaskIds.mockResolvedValueOnce([]);
    expect(
      (
        await backend.getSession({
          workspacePath: "/workspace",
          sessionId: "task-1",
        })
      )?.running,
    ).toBe(false);

    await backend.cancelSession({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      sessionId: "task-1",
    });
    expect(taskService.stopGeneration).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
    });
  });

  it("resolves pending permission options and elicitation responses", async () => {
    const { services, taskService } = createFakeServices();
    const backend = createBackend(services);

    await expect(
      backend.respondPermission({
        workspacePath: "/workspace",
        sessionId: "task-1",
        requestId: "req-1",
        optionId: "allow_once",
      }),
    ).resolves.toBe(true);
    expect(taskService.respondPermission).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      requestId: "req-1",
      optionId: "allow_once",
      response: { decision: "allow" },
    });

    await expect(
      backend.respondPermission({
        workspacePath: "/workspace",
        sessionId: "task-1",
        requestId: "req-1",
        optionId: "missing",
      }),
    ).resolves.toBe(false);
    expect(taskService.respondPermission).toHaveBeenCalledTimes(1);

    await expect(
      backend.respondElicitation({
        workspacePath: "/workspace",
        workspaceIdentity: "local:/workspace",
        sessionId: "task-1",
        requestId: "ask-1",
        action: "decline",
      }),
    ).resolves.toBe(true);
    expect(taskService.respondElicitation).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      requestId: "ask-1",
      action: "decline",
      clientMode: "web-remote-replayable",
    });

    await expect(
      backend.respondElicitation({
        workspacePath: "/workspace",
        sessionId: "task-1",
        requestId: "ask-missing",
        action: "accept",
      }),
    ).resolves.toBe(false);
    expect(taskService.respondElicitation).toHaveBeenCalledTimes(1);
  });

  it("lists sessions through the workspace target", async () => {
    const { services, taskService } = createFakeServices();
    const backend = createBackend(services);

    const sessions = await backend.listSessions({ workspacePath: "/workspace" });
    expect(sessions).toEqual([{ taskId: "task-1" }, { taskId: "task-2" }]);
    expect(taskService.listTasks).toHaveBeenCalledWith({ workspacePath: "/workspace" });
  });

  it("resolves projects, enriches projectId, and makes idempotent creation retry-safe", async () => {
    const { services, taskService } = createFakeServices();
    const rootPath = join(tmpdir(), "zcode-local-api-project");
    const alternatePath = process.platform === "win32" ? rootPath.replaceAll("\\", "/") : rootPath;
    const lowercasePath = process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
    const projectService = {
      readProjects: vi.fn(async () => [
        {
          id: "proj-1",
          hostId: "local",
          name: "Project",
          nameOverridden: false,
          roots: [{ rootPath, position: 0, isPrimary: true }],
          position: 0,
          pinned: false,
          deleted: false,
          createdAt: 0,
          updatedAt: 0,
          primaryRootStatus: "available",
        },
        {
          id: "proj-deleted",
          hostId: "local",
          name: "Deleted",
          nameOverridden: false,
          roots: [{ rootPath: "/deleted", position: 0, isPrimary: true }],
          position: 1,
          pinned: false,
          deleted: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ]),
      readTree: vi.fn(async () => ({
        projects: [],
        tasks: [{ taskId: "task-1", projectId: "proj-1", workspacePath: rootPath }],
      })),
    };
    Object.assign(services, { projectService });
    const backend = createBackend(services);

    const projects = await backend.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      projectId: "proj-1",
      workspacePath: rootPath,
      primaryRootStatus: "available",
    });

    const sessions = await backend.listSessions({ projectId: "proj-1" });
    expect(sessions).toEqual([
      { taskId: "task-1", projectId: "proj-1" },
      { taskId: "task-2", projectId: "proj-1" },
    ]);
    expect(taskService.listTasks).toHaveBeenCalledWith({ workspacePath: rootPath });

    const created = await backend.createSession({
      workspacePath: lowercasePath,
      content: "check status",
      idempotencyKey: "job-1",
    });
    expect(created).toMatchObject({
      session: { taskId: "task-1", projectId: "proj-1" },
      prompt: { inputId: "job-1" },
    });
    expect(taskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: rootPath,
        projectId: "proj-1",
        v4Create: true,
        creationCommand: { clientId: "desktop-local-api", commandId: "job-1" },
      }),
    );
    expect(taskService.sendPrompt).toHaveBeenLastCalledWith({
      taskId: "task-1",
      traceId: "job-1",
      content: "check status",
      clientMode: "web-remote-replayable",
    });

    await backend.createSession({ workspacePath: alternatePath, projectId: "proj-1" });
    expect(taskService.createTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspacePath: rootPath, projectId: "proj-1" }),
    );

    await expect(
      backend.createSession({ workspacePath: alternatePath, projectId: "proj-1" }),
    ).resolves.toEqual({ session: { taskId: "task-1", title: "New", projectId: "proj-1" } });

    await expect(
      backend.createSession({
        workspacePath: "/not-in-project",
        projectId: "proj-1",
      }),
    ).rejects.toMatchObject({ status: 400, code: "project_root_mismatch" });

    await expect(
      backend.createSession({
        workspacePath: rootPath,
        workspaceIdentity: "remote:ssh:host:22:user:/repo",
      }),
    ).rejects.toMatchObject({ status: 400, code: "project_root_mismatch" });

    taskService.sendPrompt.mockRejectedValueOnce(new Error("prompt rejected"));
    await expect(
      backend.createSession({ workspacePath: rootPath, content: "fail prompt" }),
    ).rejects.toMatchObject({
      status: 500,
      code: "session_prompt_failed",
      details: { sessionId: "task-1", inputId: expect.any(String) },
    });
  });

  it("creates, reads, updates, and manages automations through the agent service", async () => {
    const { services, agentService } = createFakeServices();
    const backend = createBackend(services);

    const created = await backend.createAutomation({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      title: "Nightly",
      cronExpr: "0 9 * * *",
      prompt: "Check status",
      mode: "guarded",
      recurring: true,
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });
    expect(created).toEqual({ automationId: "auto-1" });
    expect(agentService.createAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      workspaceIdentity: "local:/workspace",
      title: "Nightly",
      cronExpr: "0 9 * * *",
      prompt: "Check status",
      mode: "guarded",
      recurring: true,
      modelSelection: {
        providerId: "zai-standard-api",
        modelId: "GLM-5.4",
        options: { reasoningLevel: "max" },
      },
    });

    await backend.listAutomations({ workspacePath: "/workspace" });
    expect(agentService.listAutomations).toHaveBeenCalledWith({ workspacePath: "/workspace" });

    agentService.listAutomations.mockResolvedValueOnce([{ automationId: "auto-1" }]);
    await expect(
      backend.getAutomation({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toEqual({ automationId: "auto-1" });
    await expect(
      backend.getAutomation({ workspacePath: "/workspace", automationId: "missing" }),
    ).resolves.toBeNull();

    await backend.updateAutomation({
      workspacePath: "/workspace",
      automationId: "auto-1",
      title: "Updated",
      modelSelection: null,
      mode: null,
      maxRuns: null,
      scheduleRule: null,
    });
    expect(agentService.updateAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "auto-1",
      title: "Updated",
      modelSelection: null,
      mode: null,
      maxRuns: null,
      scheduleRule: null,
    });

    agentService.listAutomations.mockResolvedValue([
      { automationId: "auto-1", lifecycleStatus: "failed" },
    ]);
    await expect(
      backend.setAutomationEnabled({
        workspacePath: "/workspace",
        automationId: "auto-1",
        enabled: false,
      }),
    ).resolves.toBe(true);
    expect(agentService.setAutomationEnabled).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "auto-1",
      enabled: false,
    });
    await expect(
      backend.restartAutomation({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toBe("restarted");
    expect(agentService.restartAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "auto-1",
    });
    agentService.listAutomations.mockResolvedValueOnce([
      { automationId: "auto-1", lifecycleStatus: "active" },
    ]);
    await expect(
      backend.restartAutomation({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toBe("not_failed");
    await expect(
      backend.runAutomationNow({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toEqual({ status: "queued" });
    expect(agentService.runAutomationNow).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "auto-1",
    });
    await expect(
      backend.listAutomationRuns({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toEqual([{ runId: "auto-1:manual:run-1" }]);
    await expect(
      backend.deleteAutomationRun({
        workspacePath: "/workspace",
        automationId: "auto-1",
        runId: "auto-1:manual:run-1",
      }),
    ).resolves.toBe(true);
    expect(agentService.deleteAutomationRun).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      runId: "auto-1:manual:run-1",
    });
    await expect(
      backend.deleteAutomation({ workspacePath: "/workspace", automationId: "auto-1" }),
    ).resolves.toBe(true);
    expect(agentService.deleteAutomation).toHaveBeenCalledWith({
      workspacePath: "/workspace",
      automationId: "auto-1",
    });

    agentService.listAutomations.mockResolvedValue([]);
    await expect(
      backend.deleteAutomation({ workspacePath: "/workspace", automationId: "missing" }),
    ).resolves.toBe(false);
    await expect(
      backend.runAutomationNow({ workspacePath: "/workspace", automationId: "missing" }),
    ).resolves.toBeNull();
    await expect(
      backend.listAutomationRuns({ workspacePath: "/workspace", automationId: "missing" }),
    ).resolves.toBeNull();
    await expect(
      backend.deleteAutomationRun({
        workspacePath: "/workspace",
        automationId: "missing",
        runId: "missing",
      }),
    ).resolves.toBe(false);
  });

  function createRemoteFixture(options: { offline?: boolean } = {}) {
    const hostId = "remote:ssh:dev.example.com:22:alice";
    const rootPath = "/srv/app";
    const workspaceIdentity = buildRemoteHostWorkspaceIdentity(hostId, rootPath);
    const remoteProject = {
      id: "remote-proj",
      hostId,
      name: "Remote App",
      nameOverridden: false,
      roots: [{ rootPath, position: 0, isPrimary: true }],
      position: 0,
      pinned: false,
      deleted: false,
      createdAt: 0,
      updatedAt: 0,
      primaryRootStatus: "available" as const,
    };
    const projectService = {
      readProjects: vi.fn(async (params?: { hostId?: string }) => {
        if (!params?.hostId) return [];
        if (params.hostId !== hostId) return [];
        if (options.offline) throw new Error("project.host-offline");
        return [remoteProject];
      }),
      readTree: vi.fn(async () => ({ projects: [remoteProject], tasks: [] })),
    };
    const remoteProjectService = {
      readDirectory: vi.fn(async () => ({
        hosts: [
          {
            id: hostId,
            membershipId: "member-1",
            kind: "ssh" as const,
            target: {
              kind: "ssh" as const,
              host: "dev.example.com",
              port: 22,
              username: "alice",
            },
            position: 0,
            connectionStatus: options.offline ? ("offline" as const) : ("online" as const),
          },
        ],
        entries: [
          {
            id: "entry-1",
            hostId,
            projectId: "remote-proj",
            name: "Remote App",
            roots: remoteProject.roots,
            legacyWorkspace: null,
            lastSyncedAt: 1,
          },
        ],
      })),
    };
    const localServices = {
      projectService,
      remoteProjectService,
    } as unknown as IServiceAccessor;
    const remote = createFakeServices();
    return {
      hostId,
      rootPath,
      workspaceIdentity,
      remoteProject,
      projectService,
      remoteProjectService,
      localServices,
      remote,
    };
  }

  it("discovers remote projects and routes session operations through remote scope attachment", async () => {
    const fixture = createRemoteFixture();
    const contexts: Array<Record<string, string | undefined> | undefined> = [];
    const backend = createDesktopLocalApiBackend({
      withServices: async <T>(
        work: (services: IServiceAccessor) => Promise<T>,
        context?: {
          workspaceIdentity?: string;
          workspacePath?: string;
          hostId?: string;
          projectId?: string;
        },
      ): Promise<T> => {
        contexts.push(context);
        return work(context?.workspaceIdentity ? fixture.remote.services : fixture.localServices);
      },
    });

    const projects = await backend.listProjects();
    expect(projects).toEqual([
      {
        projectId: "remote-proj",
        name: "Remote App",
        hostId: fixture.hostId,
        pinned: false,
        workspacePath: "/srv/app",
        workspaceIdentity: fixture.workspaceIdentity,
        connectionStatus: "online",
        primaryRootStatus: "available",
        roots: [
          {
            rootPath: "/srv/app",
            isPrimary: true,
            position: 0,
            workspaceIdentity: fixture.workspaceIdentity,
          },
        ],
      },
    ]);

    const sessions = await backend.listSessions({ projectId: "remote-proj" });
    expect(sessions).toEqual([
      { taskId: "task-1", projectId: "remote-proj" },
      { taskId: "task-2", projectId: "remote-proj" },
    ]);
    expect(fixture.remote.taskService.listTasks).toHaveBeenCalledWith({
      workspacePath: fixture.rootPath,
      workspaceIdentity: fixture.workspaceIdentity,
    });
    expect(contexts.slice(-2).map((context) => context?.workspaceIdentity)).toEqual([
      undefined,
      fixture.workspaceIdentity,
    ]);
    expect(contexts.at(-1)).toMatchObject({
      workspaceIdentity: fixture.workspaceIdentity,
      workspacePath: fixture.rootPath,
      hostId: fixture.hostId,
      projectId: "remote-proj",
    });

    const created = await backend.createSession({
      workspaceIdentity: fixture.workspaceIdentity,
      content: "check remote",
    });
    expect(created.session).toEqual({
      taskId: "task-1",
      title: "New",
      projectId: "remote-proj",
    });
    expect(fixture.remote.taskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: fixture.rootPath,
        workspaceIdentity: fixture.workspaceIdentity,
        projectId: "remote-proj",
        deferPersistenceUntilFirstPrompt: true,
      }),
    );
    expect(fixture.remote.taskService.sendPrompt).toHaveBeenCalledWith({
      taskId: "task-1",
      traceId: expect.any(String),
      content: "check remote",
      clientMode: "web-remote-replayable",
    });

    const wslIdentity = "remote:wsl:Ubuntu:/home/dev/app";
    const snapshot = await backend.getSession({
      workspaceIdentity: wslIdentity,
      sessionId: "task-1",
    });
    expect(snapshot?.session.meta.taskId).toBe("task-1");
    expect(contexts.at(-1)?.workspaceIdentity).toBe(wslIdentity);

    await backend.sendMessage({
      projectId: "remote-proj",
      sessionId: "task-1",
      content: "next",
      inputId: "remote-input-1",
    });
    expect(fixture.remote.taskService.resumeTask).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: fixture.rootPath,
      workspaceIdentity: fixture.workspaceIdentity,
    });
    expect(fixture.remote.taskService.sendPrompt).toHaveBeenLastCalledWith({
      taskId: "task-1",
      traceId: "remote-input-1",
      content: "next",
      clientMode: "web-remote-replayable",
    });

    await backend.cancelSession({ projectId: "remote-proj", sessionId: "task-1" });
    expect(fixture.remote.taskService.stopGeneration).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: fixture.rootPath,
      workspaceIdentity: fixture.workspaceIdentity,
    });

    await backend.setModel({
      projectId: "remote-proj",
      sessionId: "task-1",
      modelSelection: { providerId: "zai-standard-api", modelId: "GLM-5.4" },
    });
    expect(fixture.remote.taskService.setModel).toHaveBeenCalledWith({
      taskId: "task-1",
      traceId: expect.any(String),
      modelSelection: { providerId: "zai-standard-api", modelId: "GLM-5.4" },
    });

    await expect(
      backend.respondPermission({
        projectId: "remote-proj",
        sessionId: "task-1",
        requestId: "req-1",
        optionId: "allow_once",
      }),
    ).resolves.toBe(true);
    expect(fixture.remote.taskService.respondPermission).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: fixture.rootPath,
      workspaceIdentity: fixture.workspaceIdentity,
      requestId: "req-1",
      optionId: "allow_once",
      response: { decision: "allow" },
    });

    await expect(
      backend.respondElicitation({
        projectId: "remote-proj",
        sessionId: "task-1",
        requestId: "ask-1",
        action: "decline",
      }),
    ).resolves.toBe(true);
    expect(fixture.remote.taskService.respondElicitation).toHaveBeenCalledWith({
      taskId: "task-1",
      workspacePath: fixture.rootPath,
      workspaceIdentity: fixture.workspaceIdentity,
      requestId: "ask-1",
      action: "decline",
      clientMode: "web-remote-replayable",
    });

    await expect(
      backend.createAutomation({
        projectId: "remote-proj",
        title: "Remote job",
        prompt: "Run remotely",
        cronExpr: "0 9 * * *",
        recurring: true,
      }),
    ).rejects.toMatchObject({ status: 400, code: "remote_workspace_unsupported" });

    await expect(
      backend.getSession({
        workspaceIdentity: fixture.workspaceIdentity,
        workspacePath: "/other",
        sessionId: "task-1",
      }),
    ).rejects.toMatchObject({ status: 400, code: "project_root_mismatch" });
    await expect(
      backend.getSession({ workspaceIdentity: "remote:ssh:bad", sessionId: "task-1" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
  });

  it("returns cached offline remote projects and reports unavailable remote workspaces", async () => {
    const fixture = createRemoteFixture({ offline: true });
    const backend = createDesktopLocalApiBackend({
      withServices: async <T>(
        work: (services: IServiceAccessor) => Promise<T>,
        context?: { workspaceIdentity?: string },
      ): Promise<T> => {
        if (context?.workspaceIdentity) {
          const error = Object.assign(new Error("Remote workspace is not connected."), {
            code: "REMOTE_WORKSPACE_UNAVAILABLE",
          });
          throw error;
        }
        return work(fixture.localServices);
      },
    });

    await expect(backend.listProjects()).resolves.toEqual([
      {
        projectId: "remote-proj",
        name: "Remote App",
        hostId: fixture.hostId,
        pinned: false,
        workspacePath: "/srv/app",
        workspaceIdentity: fixture.workspaceIdentity,
        connectionStatus: "offline",
        roots: [
          {
            rootPath: "/srv/app",
            isPrimary: true,
            position: 0,
            workspaceIdentity: fixture.workspaceIdentity,
          },
        ],
      },
    ]);
    await expect(
      backend.getSession({ projectId: "remote-proj", sessionId: "task-1" }),
    ).rejects.toMatchObject({ status: 503, code: "remote_workspace_unavailable" });
  });

  it("rejects ambiguous remote workspace paths across hosts", async () => {
    const hostIds = ["remote:wsl:Ubuntu", "remote:wsl:Debian"];
    const projectService = {
      readProjects: vi.fn(async (params?: { hostId?: string }) => {
        if (!params?.hostId) return [];
        const index = hostIds.indexOf(params.hostId);
        if (index < 0) return [];
        return [
          {
            id: `proj-${index}`,
            hostId: params.hostId,
            name: `Remote ${index}`,
            nameOverridden: false,
            roots: [{ rootPath: "/repo", position: 0, isPrimary: true }],
            position: index,
            pinned: false,
            deleted: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ];
      }),
    };
    const remoteProjectService = {
      readDirectory: vi.fn(async () => ({
        hosts: hostIds.map((id, position) => ({
          id,
          membershipId: `member-${position}`,
          kind: "wsl" as const,
          target: { kind: "wsl" as const, distro: id.split(":")[2] },
          position,
          connectionStatus: "online" as const,
        })),
        entries: hostIds.map((hostId, index) => ({
          id: `entry-${index}`,
          hostId,
          projectId: `proj-${index}`,
          name: `Remote ${index}`,
          roots: [{ rootPath: "/repo", position: 0, isPrimary: true }],
          legacyWorkspace: null,
          lastSyncedAt: 1,
        })),
      })),
    };
    const backend = createDesktopLocalApiBackend({
      withServices: async (work) =>
        work({ projectService, remoteProjectService } as unknown as IServiceAccessor),
    });

    await expect(
      backend.getSession({ workspacePath: "/repo", sessionId: "task-1" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
  });
});
