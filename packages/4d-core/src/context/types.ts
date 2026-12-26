import type { AuthState } from "../config.js";

export interface FourDScope {
  dataClass?: string;
  entityKey?: string | number;
  relationName?: string;
  parent?: { dataClass: string; entityKey: string | number };
}

export interface FourDContext {
  readonly server: {
    readonly baseUrl: string;
    readonly uniqId?: string;
    readonly catalogHash?: string;
  };
  readonly session: {
    readonly userId?: string;
    readonly email?: string;
    readonly privileges: readonly string[];
    readonly state: AuthState;
  };
  readonly scope?: FourDScope;
  readonly device?: {
    readonly platform?: "ios" | "android";
    readonly appVersion?: string;
    readonly locale?: string;
  };
  readonly requestId: string;
}

export function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    const child = (value as Record<PropertyKey, unknown>)[key];
    if (child && typeof child === "object") deepFreeze(child);
  }
  return value;
}

export function createContext(input: FourDContext): FourDContext {
  return deepFreeze({
    server: { ...input.server },
    session: { ...input.session, privileges: [...input.session.privileges] },
    ...(input.scope ? { scope: { ...input.scope, ...(input.scope.parent ? { parent: { ...input.scope.parent } } : {}) } } : {}),
    ...(input.device ? { device: { ...input.device } } : {}),
    requestId: input.requestId,
  }) as FourDContext;
}

export function forkContext(
  parent: FourDContext,
  options: { scope?: FourDScope; device?: FourDContext["device"]; requestId: string },
): FourDContext {
  return createContext({
    server: parent.server,
    session: parent.session,
    scope: options.scope === undefined ? parent.scope : { ...parent.scope, ...options.scope },
    device: options.device === undefined ? parent.device : { ...parent.device, ...options.device },
    requestId: options.requestId,
  });
}
