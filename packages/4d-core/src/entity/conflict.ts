export type ConflictResolutionStrategy = "serverWins" | "clientWins" | "merge" | "manual";

export interface FourDConflict<T = unknown> {
  entityKey: string;
  base: T | null;
  local: T;
  server: T | null;
  baseStamp?: number;
  serverStamp?: number;
  conflictingAttributes: string[];
}

export type ConflictMerger<T = unknown> = (input: {
  base: T | null;
  local: T;
  server: T | null;
}) => T;

/** Pure resolution helpers. Client-wins still needs the latest server stamp. */
export function resolveConflict<T>(
  conflict: FourDConflict<T>,
  strategy: ConflictResolutionStrategy,
  merge?: ConflictMerger<T>,
): { value: T; useServerStamp: boolean } {
  switch (strategy) {
    case "serverWins":
      if (conflict.server === null) throw new Error("No server representation is available for serverWins");
      return { value: conflict.server, useServerStamp: true };
    case "clientWins":
      return { value: conflict.local, useServerStamp: true };
    case "merge": {
      if (!merge) throw new Error("The merge strategy requires a merger callback");
      return { value: merge({ base: conflict.base, local: conflict.local, server: conflict.server }), useServerStamp: true };
    }
    case "manual":
      return { value: conflict.local, useServerStamp: false };
  }
}
