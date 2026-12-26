import type { FourDContext, FourDScope } from "../context/types.js";
import { FourDError, FourDValidationError } from "../errors/errors.js";
import type { DataClass, FourDKey, QueryOptions, Selection } from "../types.js";
import { FourDConflictError } from "../errors/errors.js";

export type ActionParameterType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "date"
  | "duration"
  | "object"
  | "array"
  | "entity"
  | "selection"
  | "binary";

export interface ActionParameter {
  name: string;
  type: ActionParameterType;
  required?: boolean;
  description?: string;
  enum?: readonly unknown[];
  default?: unknown;
}

export interface ActionDefinition<Input = Record<string, unknown>, Output = unknown> {
  name: string;
  title?: string;
  description?: string;
  scope?: ActionScope;
  parameters?: readonly ActionParameter[];
  /** Marked only when a registered handler can be safely queued offline. */
  queueable?: boolean;
  /** UI hint; the handler and server still enforce permissions. */
  visibleWhen?: (context: FourDContext) => boolean;
  execute: (input: Input, context: ActionInvocationContext) => Promise<Output>;
}

export interface ActionScope {
  dataClass?: string;
  entityKey?: FourDKey;
  relationName?: string;
}

export interface ActionInvocationContext {
  readonly context: FourDContext;
  readonly scope: ActionScope;
  readonly signal?: AbortSignal;
}

export interface InvokeOptions {
  scope?: ActionScope;
  signal?: AbortSignal;
}

function typeMatches(type: ActionParameterType, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return value instanceof Date || typeof value === "string" && !Number.isNaN(Date.parse(value));
    case "duration":
      return typeof value === "number" || typeof value === "string";
    case "object":
      return !!value && typeof value === "object" && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "entity":
      return !!value && typeof value === "object" && "__KEY" in (value as Record<string, unknown>);
    case "selection":
      return !!value && typeof value === "object" && "entities" in (value as Record<string, unknown>);
    case "binary":
      return value instanceof Uint8Array || value instanceof ArrayBuffer || (typeof Blob !== "undefined" && value instanceof Blob);
  }
}

/**
 * Client-side action registry. It adds discovery, validation and context, but
 * never substitutes for server-side authorization or business rules.
 */
export class ActionRegistry {
  private readonly actions = new Map<string, ActionDefinition<never, unknown>>();
  private readonly contextProvider: () => FourDContext;

  constructor(contextProvider: () => FourDContext) {
    this.contextProvider = contextProvider;
  }

  register<Input, Output>(definition: ActionDefinition<Input, Output>): () => void {
    if (!definition || typeof definition.name !== "string" || !definition.name) {
      throw new FourDValidationError("Action requires a non-empty name");
    }
    if (typeof definition.execute !== "function") {
      throw new FourDValidationError(`Action "${definition.name}" requires an execute handler`);
    }
    const key = definition.name;
    if (this.actions.has(key)) {
      throw new FourDValidationError(`Action "${key}" is already registered`);
    }
    this.actions.set(key, definition as ActionDefinition<never, unknown>);
    return () => {
      if (this.actions.get(key) === definition) this.actions.delete(key);
    };
  }

  registerMany(definitions: readonly ActionDefinition<never, unknown>[]): () => void {
    const offs = definitions.map((definition) => this.register(definition));
    return () => {
      for (const off of offs) off();
    };
  }

  has(name: string, scope?: ActionScope): boolean {
    const definition = this.actions.get(name);
    if (!definition) return false;
    return this.isVisible(definition, scope);
  }

  private isVisible(definition: ActionDefinition<never, unknown>, scope?: ActionScope): boolean {
    const parent = definition.scope;
    if (parent) {
      if (parent.dataClass && scope?.dataClass !== parent.dataClass) return false;
      if (parent.entityKey !== undefined && String(scope?.entityKey) !== String(parent.entityKey)) return false;
      if (parent.relationName && scope?.relationName !== parent.relationName) return false;
    }
    try {
      return definition.visibleWhen?.(this.contextProvider()) ?? true;
    } catch {
      return false;
    }
  }

  list(scope?: ActionScope): readonly ActionDefinition<never, unknown>[] {
    return [...this.actions.values()].filter((definition) => this.isVisible(definition, scope));
  }

  private validate(definition: ActionDefinition<never, unknown>, input: unknown): Record<string, unknown> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new FourDValidationError(`Action "${definition.name}" requires an object input`);
    }
    const values = { ...(input as Record<string, unknown>) };
    for (const parameter of definition.parameters ?? []) {
      const value = values[parameter.name];
      if (value === undefined) {
        if (parameter.default !== undefined) {
          values[parameter.name] = parameter.default;
          continue;
        }
        if (parameter.required === true) {
          throw new FourDValidationError(`Action "${definition.name}" is missing required parameter "${parameter.name}"`);
        }
        continue;
      }
      if (!typeMatches(parameter.type, value)) {
        throw new FourDValidationError(
          `Action "${definition.name}" parameter "${parameter.name}" must be ${parameter.type}`,
        );
      }
      if (parameter.enum && !parameter.enum.includes(value)) {
        throw new FourDValidationError(
          `Action "${definition.name}" parameter "${parameter.name}" is not one of the allowed values`,
        );
      }
    }
    return values;
  }

  async invoke<Output = unknown>(name: string, input: unknown = {}, options: InvokeOptions = {}): Promise<Output> {
    const definition = this.actions.get(name);
    if (!definition) throw new FourDError("not-found", `Action "${name}" is not registered`);
    const context = this.contextProvider();
    const scope = options.scope ?? {};
    if (definition.scope) {
      if (definition.scope.dataClass && scope.dataClass !== definition.scope.dataClass) {
        throw new FourDValidationError(`Action "${name}" is scoped to ${definition.scope.dataClass}`);
      }
      if (definition.scope.entityKey !== undefined && String(scope.entityKey) !== String(definition.scope.entityKey)) {
        throw new FourDValidationError(`Action "${name}" is scoped to a different entity`);
      }
    }
    if (!this.isVisible(definition, scope)) {
      throw new FourDError("forbidden", `Action "${name}" is not available in this context`);
    }
    const values = this.validate(definition, input);
    return definition.execute(values as never, {
      context,
      scope,
      ...(options.signal ? { signal: options.signal } : {}),
    }) as Promise<Output>;
  }
}

export interface StandardEntityActionsOptions<T extends object> {
  readonly dataClass: DataClass<T>;
  readonly entityKey?: FourDKey;
  /** Binds these actions to the scope supplied at invocation time. */
  readonly scopeFromContext?: boolean;
}

/**
 * Registers explicit CRUD actions over a known DataClass. These handlers call
 * SDK methods; they do not assume any tenant-specific server function exists.
 */
export function registerStandardEntityActions<T extends object>(
  registry: ActionRegistry,
  options: StandardEntityActionsOptions<T>,
): () => void {
  const dataClass = options.dataClass;
  const entityKey = options.entityKey;
  const offs: (() => void)[] = [];

  offs.push(registry.register({
    name: `${dataClass.name}.query`,
    title: `Query ${dataClass.name}`,
    scope: { dataClass: dataClass.name },
    parameters: [{ name: "filter", type: "string" }, { name: "top", type: "integer" }],
    execute: async (input: { filter?: string; top?: number } = {}, ctx) => {
      const query: QueryOptions = {};
      if (input.filter !== undefined) query.filter = input.filter;
      if (input.top !== undefined) query.top = input.top;
      return dataClass.list({ ...query, ...(ctx.signal ? { signal: ctx.signal } : {}) }) as Promise<Selection<T>>;
    },
  }));

  offs.push(registry.register({
    name: `${dataClass.name}.create`,
    title: `Create ${dataClass.name}`,
    scope: { dataClass: dataClass.name },
    parameters: [{ name: "values", type: "object", required: true }],
    queueable: false,
    execute: async (input: { values: Partial<T> }, ctx) => {
      return dataClass.create(input.values, ctx.signal ? { signal: ctx.signal } : {});
    },
  }));

  const keyed = entityKey ?? undefined;
  const entityActionScope = keyed !== undefined ? { dataClass: dataClass.name, entityKey: keyed } : { dataClass: dataClass.name };
  offs.push(registry.register({
    name: `${dataClass.name}.get`,
    title: `Get ${dataClass.name}`,
    scope: entityActionScope,
    execute: async (_input: unknown, ctx) => {
      const key = ctx.scope.entityKey ?? entityKey;
      if (key === undefined) throw new FourDValidationError("This action needs an entity key in its scope");
      return dataClass.get(key, ctx.signal ? { signal: ctx.signal } : {});
    },
  }));

  offs.push(registry.register({
    name: `${dataClass.name}.update`,
    title: `Update ${dataClass.name}`,
    scope: entityActionScope,
    parameters: [
      { name: "entity", type: "object", required: true },
      { name: "changes", type: "object", required: true },
    ],
    execute: async (input: { entity: { __KEY: FourDKey; __STAMP?: number }; changes: Partial<T> }, ctx) => {
      try {
        return await dataClass.update(input.entity, input.changes, ctx.signal ? { signal: ctx.signal } : {});
      } catch (error) {
        if (error instanceof FourDConflictError) throw error;
        throw error;
      }
    },
  }));

  offs.push(registry.register({
    name: `${dataClass.name}.delete`,
    title: `Delete ${dataClass.name}`,
    scope: entityActionScope,
    execute: async (_input: unknown, ctx) => {
      const key = ctx.scope.entityKey ?? entityKey;
      if (key === undefined) throw new FourDValidationError("This action needs an entity key in its scope");
      await dataClass.delete(key, ctx.signal ? { signal: ctx.signal } : {});
      return { deleted: true, key };
    },
  }));

  return () => {
    for (const off of offs) off();
  };
}
