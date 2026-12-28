import type {
  ModelSelection,
  ZCodeConfigOption,
  ZCodeTaskMeta,
  ZCodeTaskMode,
  ZCodeTaskSnapshot,
} from "@zcode/shared";
import type { DesktopLocalApiAutomationBackend } from "./automationContract.js";
import type { DesktopLocalApiProjectBackend } from "./projectContract.js";
import type { LocalApiWorkspaceTarget } from "./workspaceContract.js";

export type {
  DesktopLocalApiAutomationIdInput,
  DesktopLocalApiAutomationBackend,
  DesktopLocalApiCreateAutomationInput,
  DesktopLocalApiDeleteAutomationRunInput,
  DesktopLocalApiRestartAutomationResult,
  DesktopLocalApiRunAutomationNowResult,
  DesktopLocalApiSetAutomationEnabledInput,
  DesktopLocalApiUpdateAutomationInput,
} from "./automationContract.js";
export type {
  DesktopLocalApiProjectBackend,
  DesktopLocalApiProjectConnectionStatus,
  DesktopLocalApiProjectInfo,
  DesktopLocalApiProjectRoot,
  DesktopLocalApiPrimaryRootStatus,
} from "./projectContract.js";
export type {
  LocalApiWorkspaceTarget,
  ResolvedLocalApiWorkspaceTarget,
} from "./workspaceContract.js";

export type DesktopLocalApiSessionState =
  | "running"
  | "waiting_for_user"
  | "completed"
  | "error"
  | "idle";

export type DesktopLocalApiTaskMeta = ZCodeTaskMeta & {
  projectId?: string;
};

export type DesktopLocalApiSessionSnapshot = Omit<ZCodeTaskSnapshot, "meta"> & {
  meta: DesktopLocalApiTaskMeta;
};

export interface DesktopLocalApiGetSessionResult {
  session: DesktopLocalApiSessionSnapshot;
  running: boolean;
  state: DesktopLocalApiSessionState;
}

export interface DesktopLocalApiCreateSessionInput extends LocalApiWorkspaceTarget {
  mode?: ZCodeTaskMode;
  model?: string;
  thoughtLevel?: string;
  content?: string;
  idempotencyKey?: string;
}

export interface DesktopLocalApiGetSessionInput extends LocalApiWorkspaceTarget {
  sessionId: string;
  messageLimit?: number;
}

export interface DesktopLocalApiSendMessageInput extends LocalApiWorkspaceTarget {
  sessionId: string;
  content: string;
  inputId?: string;
}

export interface DesktopLocalApiCancelSessionInput extends LocalApiWorkspaceTarget {
  sessionId: string;
}

export interface DesktopLocalApiSetModelInput extends LocalApiWorkspaceTarget {
  sessionId: string;
  modelSelection: ModelSelection;
}

export interface DesktopLocalApiPermissionResponseInput extends LocalApiWorkspaceTarget {
  sessionId: string;
  requestId: string;
  optionId: string;
}

export interface DesktopLocalApiElicitationResponseInput extends LocalApiWorkspaceTarget {
  sessionId: string;
  requestId: string;
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}

/**
 * 会话能力后端：HTTP adapter 只做协议校验，所有读写都经 Desktop main 注入的
 * Host 服务访问器转发到窗口 Host，不自行持有会话状态。
 */
export interface DesktopLocalApiSessionBackend {
  listSessions(input: LocalApiWorkspaceTarget): Promise<DesktopLocalApiTaskMeta[]>;
  createSession(
    input: DesktopLocalApiCreateSessionInput,
  ): Promise<{ session: DesktopLocalApiTaskMeta; prompt?: { inputId: string } }>;
  getSession(
    input: DesktopLocalApiGetSessionInput,
  ): Promise<DesktopLocalApiGetSessionResult | null>;
  sendMessage(
    input: DesktopLocalApiSendMessageInput,
  ): Promise<{ sessionId: string; inputId: string }>;
  cancelSession(input: DesktopLocalApiCancelSessionInput): Promise<void>;
  setModel(input: DesktopLocalApiSetModelInput): Promise<ZCodeConfigOption[]>;
  respondPermission(input: DesktopLocalApiPermissionResponseInput): Promise<boolean>;
  respondElicitation(input: DesktopLocalApiElicitationResponseInput): Promise<boolean>;
}

export type DesktopLocalApiBackend = DesktopLocalApiSessionBackend &
  DesktopLocalApiAutomationBackend &
  DesktopLocalApiProjectBackend;

export interface DesktopLocalApiConfig {
  enabled: boolean;
  host: string;
  port: number;
  token: string;
}

export interface DesktopLocalApiRuntimeInfo {
  host: string;
  port: number;
  url: string;
  updatedAt: number;
}

export interface DesktopLocalApiLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface DesktopLocalApiServerHandle {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}
