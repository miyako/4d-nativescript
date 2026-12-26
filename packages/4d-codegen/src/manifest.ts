import type { QueryOptions } from "@miyako/4d-core";

export interface ManifestParameter {
  name: string;
  type?: string;
  optional?: boolean;
}

export interface ManifestFunction {
  name: string;
  /** Data class or singleton target. Required for non-root scopes. */
  target?: string;
  scope?: "root" | "dataclass" | "entity" | "singleton";
  parameters?: (ManifestParameter | string)[];
  returns?: string;
  description?: string;
}

export interface ManifestAction {
  name: string;
  title?: string;
  description?: string;
  scope?: { dataClass?: string; relationName?: string };
  queueable?: boolean;
  parameters?: { name: string; type?: string; required?: boolean; enum?: readonly unknown[] }[];
}

export interface ManifestSeedScope {
  name: string;
  dataClass: string;
  query?: QueryOptions;
}

export interface CodegenManifest {
  version?: 1;
  /** Map a catalog type name or `DataClass.attribute` to a TypeScript type. */
  scalars?: Record<string, string>;
  long64?: "string" | "number";
  functions?: ManifestFunction[];
  actions?: ManifestAction[];
  seeds?: ManifestSeedScope[];
  syncScopes?: Record<string, unknown>[];
}

export interface CodegenReport {
  catalogHash: string;
  catalogVersion?: string;
  dataClasses: string[];
  functions: number;
  actions: number;
  unknownTypes: { dataClass: string; attribute: string; type?: string; kind?: string }[];
  warnings: string[];
}

export function emptyManifest(): CodegenManifest {
  return {};
}
