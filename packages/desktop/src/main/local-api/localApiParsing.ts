import {
  modelSelectionSchema,
  parseModelPickerValue,
  zcodeAutomationScheduleRuleSchema,
  type ModelSelection,
  type ZCodeAutomationScheduleRule,
  type ZCodeTaskMode,
} from "@zcode/shared";
import type { DesktopLocalApiUpdateAutomationInput, LocalApiWorkspaceTarget } from "./contract.js";
import { LocalApiError } from "./localApiError.js";

const TASK_MODES = new Set([
  "default",
  "yolo",
  "guarded",
  "plan",
  "edit",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "autoEdit",
  "build",
]);

export function requireString(
  value: unknown,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== "string") {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a string.`);
  }
  const trimmed = value.trim();
  if (!options.allowEmpty && !trimmed) {
    throw new LocalApiError(400, "invalid_request", `"${field}" is required.`);
  }
  return trimmed;
}

export function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a string.`);
  }
  return value.trim() || undefined;
}

export function parsePositiveInt(value: unknown, field: string, max?: number): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a positive integer.`);
  }
  return max !== undefined ? Math.min(parsed, max) : parsed;
}

function hasOwn(source: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, field);
}

function parseRequiredInteger(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be an integer.`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be >= ${options.min}.`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be <= ${options.max}.`);
  }
  return value;
}

export function parseOptionalInteger(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): number | undefined {
  if (value === undefined) return undefined;
  return parseRequiredInteger(value, field, options);
}

export function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a boolean.`);
  }
  return value;
}

export function parseOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  return parseBoolean(value, field);
}

export function parseWorkspaceTarget(source: Record<string, unknown>) {
  const workspacePath = requireString(source.workspacePath, "workspacePath");
  const workspaceIdentity = optionalString(source.workspaceIdentity, "workspaceIdentity");
  return {
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  };
}

export function parseWorkspaceTargetFromBodyOrQuery(
  body: Record<string, unknown>,
  url: URL,
): LocalApiWorkspaceTarget {
  const source =
    typeof body.workspacePath === "string" ? body : Object.fromEntries(url.searchParams.entries());
  return parseWorkspaceTarget(source);
}

export function parseTaskMode(value: unknown): ZCodeTaskMode | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseRequiredTaskMode(value);
}

function parseRequiredTaskMode(value: unknown): ZCodeTaskMode {
  if (typeof value !== "string" || !TASK_MODES.has(value)) {
    throw new LocalApiError(400, "invalid_request", `"mode" is not a supported task mode.`);
  }
  return value as ZCodeTaskMode;
}

export function parseScheduleRule(value: unknown): ZCodeAutomationScheduleRule {
  const parsed = zcodeAutomationScheduleRuleSchema.safeParse(value);
  if (!parsed.success) {
    throw new LocalApiError(
      400,
      "invalid_request",
      `"scheduleRule" is invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return parsed.data;
}

export function parseOptionalModelSelection(
  body: Record<string, unknown>,
  options: { allowNull?: boolean } = {},
): ModelSelection | null | undefined {
  const hasStructuredKey = hasOwn(body, "modelSelection");
  const hasModelKey = hasOwn(body, "model");
  const hasThoughtKey = hasOwn(body, "thoughtLevel");
  if (!hasStructuredKey && !hasModelKey && !hasThoughtKey) return undefined;

  const thoughtLevel = optionalString(body.thoughtLevel, "thoughtLevel");
  if (hasStructuredKey && body.modelSelection === null) {
    if (hasModelKey || thoughtLevel !== undefined) {
      throw new LocalApiError(
        400,
        "invalid_request",
        'Use either "modelSelection" or "model"/"thoughtLevel", not both.',
      );
    }
    if (options.allowNull) return null;
    throw new LocalApiError(400, "invalid_request", '"modelSelection" cannot be null.');
  }
  if (hasStructuredKey && body.modelSelection !== undefined) {
    if (hasModelKey || thoughtLevel !== undefined) {
      throw new LocalApiError(
        400,
        "invalid_request",
        'Use either "modelSelection" or "model"/"thoughtLevel", not both.',
      );
    }
    const parsed = modelSelectionSchema.safeParse(body.modelSelection);
    if (!parsed.success) {
      throw new LocalApiError(
        400,
        "invalid_request",
        `"modelSelection" is invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    return parsed.data;
  }
  if (!hasModelKey) {
    if (thoughtLevel !== undefined) {
      throw new LocalApiError(
        400,
        "invalid_request",
        '"thoughtLevel" requires "model" or "modelSelection".',
      );
    }
    throw new LocalApiError(400, "invalid_request", '"modelSelection" or "model" is required.');
  }
  const model = requireString(body.model, "model");
  let selection: ModelSelection;
  try {
    selection = parseModelPickerValue(model);
  } catch (error) {
    throw new LocalApiError(
      400,
      "invalid_request",
      error instanceof Error ? error.message : "Invalid model.",
    );
  }
  if (thoughtLevel !== undefined) {
    selection = {
      ...selection,
      options: { ...(selection.options ?? {}), reasoningLevel: thoughtLevel },
    };
  }
  return selection;
}

export function parseModelSelection(
  body: Record<string, unknown>,
  thoughtLevel: string | undefined,
): ModelSelection {
  const hasStructured = body.modelSelection !== undefined && body.modelSelection !== null;
  const hasModelString = body.model !== undefined && body.model !== null;
  if (hasStructured && (hasModelString || thoughtLevel !== undefined)) {
    throw new LocalApiError(
      400,
      "invalid_request",
      'Use either "modelSelection" or "model"/"thoughtLevel", not both.',
    );
  }

  let selection: ModelSelection;
  if (hasStructured) {
    const parsed = modelSelectionSchema.safeParse(body.modelSelection);
    if (!parsed.success) {
      throw new LocalApiError(
        400,
        "invalid_request",
        `"modelSelection" is invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    selection = parsed.data;
  } else {
    const model = requireString(body.model, "model");
    try {
      selection = parseModelPickerValue(model);
    } catch (error) {
      throw new LocalApiError(
        400,
        "invalid_request",
        error instanceof Error ? error.message : "Invalid model.",
      );
    }
  }

  if (thoughtLevel !== undefined) {
    selection = {
      ...selection,
      options: { ...(selection.options ?? {}), reasoningLevel: thoughtLevel },
    };
  }
  return selection;
}

export function parseUpdateAutomationBody(
  body: Record<string, unknown>,
  automationId: string,
): DesktopLocalApiUpdateAutomationInput {
  const target = parseWorkspaceTarget(body);
  const input: DesktopLocalApiUpdateAutomationInput = { ...target, automationId };
  let hasUpdate = false;
  if (hasOwn(body, "title")) {
    input.title = requireString(body.title, "title");
    hasUpdate = true;
  }
  if (hasOwn(body, "cronExpr")) {
    input.cronExpr = requireString(body.cronExpr, "cronExpr");
    hasUpdate = true;
  }
  if (hasOwn(body, "prompt")) {
    input.prompt = requireString(body.prompt, "prompt");
    hasUpdate = true;
  }
  const modelSelection = parseOptionalModelSelection(body, { allowNull: true });
  if (modelSelection !== undefined) {
    input.modelSelection = modelSelection;
    hasUpdate = true;
  }
  if (hasOwn(body, "mode")) {
    input.mode = body.mode === null ? null : parseRequiredTaskMode(body.mode);
    hasUpdate = true;
  }
  if (hasOwn(body, "recurring")) {
    input.recurring = parseBoolean(body.recurring, "recurring");
    hasUpdate = true;
  }
  if (hasOwn(body, "maxRuns")) {
    input.maxRuns =
      body.maxRuns === null ? null : parseRequiredInteger(body.maxRuns, "maxRuns", { min: 1 });
    hasUpdate = true;
  }
  if (hasOwn(body, "endAt")) {
    input.endAt =
      body.endAt === null ? null : parseRequiredInteger(body.endAt, "endAt", { min: 0 });
    hasUpdate = true;
  }
  if (hasOwn(body, "scheduleRule")) {
    input.scheduleRule = body.scheduleRule === null ? null : parseScheduleRule(body.scheduleRule);
    hasUpdate = true;
  }
  if (hasOwn(body, "scheduleEditedByUser")) {
    input.scheduleEditedByUser = parseBoolean(body.scheduleEditedByUser, "scheduleEditedByUser");
    hasUpdate = true;
  }
  if (!hasUpdate) {
    throw new LocalApiError(
      400,
      "invalid_request",
      "Automation update requires at least one mutable field.",
    );
  }
  return input;
}
