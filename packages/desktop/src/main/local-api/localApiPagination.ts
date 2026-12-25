import { LocalApiError } from "./localApiError.js";

const encodeCursor = (offset: number): string =>
  Buffer.from(String(offset), "utf8").toString("base64url");

export function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor === "") return 0;
  let decoded = "";
  try {
    decoded = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new LocalApiError(400, "invalid_request", '"cursor" is invalid.');
  }
  if (!/^(0|[1-9]\d*)$/.test(decoded)) {
    throw new LocalApiError(400, "invalid_request", '"cursor" is invalid.');
  }
  const offset = Number(decoded);
  if (!Number.isSafeInteger(offset)) {
    throw new LocalApiError(400, "invalid_request", '"cursor" is invalid.');
  }
  return offset;
}

export function paginate<T>(
  items: readonly T[],
  options: { limit: number; cursor?: string },
): { items: T[]; nextCursor?: string } {
  const offset = decodeCursor(options.cursor);
  const page = items.slice(offset, offset + options.limit);
  const nextOffset = offset + options.limit;
  return {
    items: page,
    ...(nextOffset < items.length ? { nextCursor: encodeCursor(nextOffset) } : {}),
  };
}
