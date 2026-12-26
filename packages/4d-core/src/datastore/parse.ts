import { FourDError } from "../errors/errors.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function unwrapResult<R>(body: unknown): R {
  if (isObject(body) && "result" in body) return body.result as R;
  return body as R;
}

export function parseEntityWire(raw: unknown, operation = "entity"): Record<string, unknown> {
  let candidate = raw;
  if (Array.isArray(candidate)) {
    if (candidate.length === 0) throw new FourDError("protocol", "The server returned no entity", { operation });
    candidate = candidate[0];
  }
  if (isObject(candidate) && !("__KEY" in candidate) && isObject(candidate.result)) {
    candidate = candidate.result;
  }
  if (!isObject(candidate)) {
    throw new FourDError("protocol", "Unexpected entity response shape", { operation, responseBody: raw });
  }
  if (candidate.__KEY === undefined || candidate.__KEY === null || candidate.__KEY === "") {
    throw new FourDError("protocol", "Entity response is missing __KEY", { operation, responseBody: raw });
  }
  return { ...candidate, __KEY: String(candidate.__KEY) };
}

export interface ParsedSelection {
  wires: Record<string, unknown>[];
  count: number;
  sent: number;
  first: number;
  entityModel?: string;
  globalStamp?: number;
  entitySetId?: string;
  raw: unknown;
}

export function parseSelectionWire(raw: unknown, fallbackFirst = 0, operation = "query"): ParsedSelection {
  if (Array.isArray(raw)) {
    const wires = raw.filter(isObject).map((item) => ({ ...item }));
    return { wires, count: wires.length, sent: wires.length, first: fallbackFirst, raw };
  }
  if (!isObject(raw)) {
    throw new FourDError("protocol", "Unexpected selection response shape", { operation, responseBody: raw });
  }
  let root: Record<string, unknown> = raw;
  if (!Array.isArray(root.data) && Array.isArray(root.result)) {
    root = { ...root, data: root.result };
  }
  if (root.result && isObject(root.result) && Array.isArray(root.result.data)) {
    root = root.result;
  }
  const data = root.data ?? root.entities ?? root.__ENTITIES;
  const wires = (Array.isArray(data) ? data.filter(isObject) : []).map((item) => ({ ...item }));
  const countValue = root.__COUNT ?? root.count;
  const sentValue = root.__SENT ?? root.sent ?? root.__SENTINEL;
  const firstValue = root.__FIRST ?? root.first;
  const count = typeof countValue === "number" ? countValue : wires.length;
  const sent = typeof sentValue === "number" ? sentValue : wires.length;
  const first = typeof firstValue === "number" ? firstValue : fallbackFirst;
  const entitySetRaw = root.__ENTITYSET ?? root.__entitySet ?? root.__entitySetId ?? root.entitySetId;
  const globalStampValue = root.__GlobalStamp ?? root.__globalStamp;
  const modelValue = root.__DATACLASS ?? root.__entityModel;
  return {
    wires,
    count,
    sent,
    first,
    ...(typeof entitySetRaw === "string" ? { entitySetId: entitySetRaw } : {}),
    ...(typeof globalStampValue === "number" ? { globalStamp: globalStampValue } : {}),
    ...(typeof modelValue === "string" ? { entityModel: modelValue } : {}),
    raw,
  };
}
