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

function hasOwn(source: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, field);
}

export function assertAllowedFields(
  source: Record<string, unknown>,
  allowed: readonly string[],
  label = "body",
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(source)) {
    if (!allowedSet.has(key)) {
      throw new LocalApiError(400, "invalid_request", `Unknown ${label} field "${key}".`);
    }
  }
}

export function hasWorkspaceSelector(source: Record<string, unknown>): boolean {
  return (
    typeof source.workspacePath === "string" ||
    typeof source.workspaceIdentity === "string" ||
    typeof source.projectId === "string"
  );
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

export function parseWorkspaceTarget(source: Record<string, unknown>): LocalApiWorkspaceTarget {
  const workspacePath = optionalString(source.workspacePath, "workspacePath");
  const workspaceIdentity = optionalString(source.workspaceIdentity, "workspaceIdentity");
  const projectId = optionalString(source.projectId, "projectId");
  if (!workspacePath && !workspaceIdentity && !projectId) {
    throw new LocalApiError(
      400,
      "invalid_request",
      '"workspacePath", "workspaceIdentity", or "projectId" is required.',
    );
  }
  return {
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(projectId ? { projectId } : {}),
  };
}

export function parseOptionalQueryInt(
  value: string | undefined,
  field: string,
  options: { min?: number; max?: number } = {},
): number | undefined {
  if (value === undefined || value === "") return undefined;
  return parseRequiredInteger(Number(value), field, options);
}

export function parsePaginationQuery(
  source: Record<string, unknown>,
  options: { defaultLimit?: number; maxLimit?: number } = {},
): { limit: number; cursor?: string } {
  const defaultLimit = options.defaultLimit ?? 200;
  const maxLimit = options.maxLimit ?? 500;
  const limitRaw = source.limit;
  const limit =
    limitRaw === undefined || limitRaw === null || limitRaw === ""
      ? defaultLimit
      : parseRequiredInteger(typeof limitRaw === "number" ? limitRaw : Number(limitRaw), "limit", {
          min: 1,
          max: maxLimit,
        });
  const cursor = optionalString(source.cursor, "cursor");
  return {
    limit,
    ...(cursor ? { cursor } : {}),
  };
}

export function parseElicitationContent(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new LocalApiError(400, "invalid_request", '"content" must be a JSON object.');
  }
  const record = value as Record<string, unknown>;
  const content: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (key === "answers") {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new LocalApiError(400, "invalid_request", '"content.answers" must be an object.');
      }
      const answers: Record<string, string | string[]> = {};
      for (const [question, answer] of Object.entries(entry as Record<string, unknown>)) {
        if (typeof answer === "string") {
          answers[question] = answer;
        } else if (Array.isArray(answer) && answer.every((item) => typeof item === "string")) {
          answers[question] = answer;
        } else {
          throw new LocalApiError(
            400,
            "invalid_request",
            '"content.answers" values must be strings or string arrays.',
          );
        }
      }
      content.answers = answers;
      continue;
    }
    if (key === "annotations") {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new LocalApiError(400, "invalid_request", '"content.annotations" must be an object.');
      }
      const annotations: Record<string, { preview?: string; notes?: string }> = {};
      for (const [question, raw] of Object.entries(entry as Record<string, unknown>)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new LocalApiError(
            400,
            "invalid_request",
            '"content.annotations" values must be objects.',
          );
        }
        const annotation = raw as Record<string, unknown>;
        assertAllowedFields(annotation, ["preview", "notes"], "content.annotations value");
        if (
          (annotation.preview !== undefined && typeof annotation.preview !== "string") ||
          (annotation.notes !== undefined && typeof annotation.notes !== "string")
        ) {
          throw new LocalApiError(
            400,
            "invalid_request",
            '"content.annotations" preview/notes must be strings.',
          );
        }
        annotations[question] = {
          ...(typeof annotation.preview === "string" ? { preview: annotation.preview } : {}),
          ...(typeof annotation.notes === "string" ? { notes: annotation.notes } : {}),
        };
      }
      content.annotations = annotations;
      continue;
    }
    if (key === "answer" || /^answer_\d+$/.test(key)) {
      const answer = entry;
      if (
        typeof answer !== "string" &&
        !(Array.isArray(answer) && answer.every((item) => typeof item === "string"))
      ) {
        throw new LocalApiError(
          400,
          "invalid_request",
          `"content.${key}" must be a string or string array.`,
        );
      }
      content[key] = answer;
      continue;
    }
    throw new LocalApiError(400, "invalid_request", `Unknown content field "${key}".`);
  }
  return content;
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
  // anchorAt 由 AutomationService 按服务端真实时间重写；调用方无需猜测锚点，缺省时补占位值再校验。
  const input =
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !hasOwn(value as Record<string, unknown>, "anchorAt")
      ? { ...(value as Record<string, unknown>), anchorAt: 0 }
      : value;
  const parsed = zcodeAutomationScheduleRuleSchema.safeParse(input);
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
