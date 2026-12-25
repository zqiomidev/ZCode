import type {
  ModelSelection,
  ZCodeAutomation,
  ZCodeAutomationRun,
  ZCodeAutomationScheduleRule,
  ZCodeTaskMode,
} from "@zcode/shared";
import type { LocalApiWorkspaceTarget } from "./workspaceContract.js";

export interface DesktopLocalApiCreateAutomationInput extends LocalApiWorkspaceTarget {
  title: string;
  cronExpr: string;
  prompt: string;
  relativeDelayMinutes?: number;
  modelSelection?: ModelSelection;
  mode?: ZCodeTaskMode;
  recurring?: boolean;
  maxRuns?: number;
  endAt?: number;
  scheduleRule?: ZCodeAutomationScheduleRule;
}

export interface DesktopLocalApiAutomationIdInput extends LocalApiWorkspaceTarget {
  automationId: string;
}

export interface DesktopLocalApiUpdateAutomationInput extends LocalApiWorkspaceTarget {
  automationId: string;
  title?: string;
  cronExpr?: string;
  prompt?: string;
  recurring?: boolean;
  maxRuns?: number | null;
  endAt?: number | null;
  modelSelection?: ModelSelection | null;
  mode?: ZCodeTaskMode | null;
  scheduleRule?: ZCodeAutomationScheduleRule | null;
  scheduleEditedByUser?: boolean;
}

export interface DesktopLocalApiSetAutomationEnabledInput extends DesktopLocalApiAutomationIdInput {
  enabled: boolean;
}

export interface DesktopLocalApiDeleteAutomationRunInput extends DesktopLocalApiAutomationIdInput {
  runId: string;
}

export type DesktopLocalApiRestartAutomationResult = "restarted" | "not_found" | "not_failed";

export interface DesktopLocalApiRunAutomationNowResult {
  status: "queued" | "duplicate";
  runId?: string;
  sessionId?: string;
}

/**
 * 定时任务能力后端：复用 Window Host 的既有 AutomationService 调度链路，
 * 本机 API 只做请求校验与转发，不持有第二份定时任务状态。
 */
export interface DesktopLocalApiAutomationBackend {
  listAutomations(input: LocalApiWorkspaceTarget): Promise<ZCodeAutomation[]>;
  getAutomation(input: DesktopLocalApiAutomationIdInput): Promise<ZCodeAutomation | null>;
  createAutomation(input: DesktopLocalApiCreateAutomationInput): Promise<ZCodeAutomation>;
  updateAutomation(input: DesktopLocalApiUpdateAutomationInput): Promise<ZCodeAutomation | null>;
  deleteAutomation(input: DesktopLocalApiAutomationIdInput): Promise<boolean>;
  setAutomationEnabled(input: DesktopLocalApiSetAutomationEnabledInput): Promise<boolean>;
  restartAutomation(
    input: DesktopLocalApiAutomationIdInput,
  ): Promise<DesktopLocalApiRestartAutomationResult>;
  runAutomationNow(
    input: DesktopLocalApiAutomationIdInput,
  ): Promise<DesktopLocalApiRunAutomationNowResult | null>;
  listAutomationRuns(input: DesktopLocalApiAutomationIdInput): Promise<ZCodeAutomationRun[] | null>;
  deleteAutomationRun(input: DesktopLocalApiDeleteAutomationRunInput): Promise<boolean>;
}
