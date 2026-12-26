import { FourDValidationError } from "../errors/errors.js";
import type { Entity, QueryBuilder, QueryOptions, Selection } from "../types.js";

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new FourDValidationError(`${name} must be a non-negative integer`);
  }
  return value;
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/**
 * Immutable 4D query builder. 4D query language is sent verbatim; this class
 * only validates paging values and serialises the supported query controls.
 */
export class FourDQueryBuilder<T extends object> implements QueryBuilder<T> {
  constructor(
    private readonly state: QueryOptions = {},
    private readonly executor: (options: QueryOptions) => Promise<Selection<T>>,
  ) {}

  private derive(patch: Partial<QueryOptions>): FourDQueryBuilder<T> {
    return new FourDQueryBuilder({ ...this.state, ...patch }, this.executor);
  }

  filter(expression: string, paramsOrArg?: readonly unknown[] | unknown, ...more: unknown[]): QueryBuilder<T> {
    if (typeof expression !== "string" || expression.trim() === "") {
      throw new FourDValidationError("Filter expression must be a non-empty string");
    }
    let params: unknown[] | undefined;
    if (Array.isArray(paramsOrArg)) params = [...paramsOrArg];
    else if (paramsOrArg !== undefined) params = [paramsOrArg, ...more];
    else if (more.length > 0) params = more;
    return this.derive({
      filter: expression,
      ...(params && params.length > 0 ? { params } : {}),
    });
  }

  orderBy(expression: string): QueryBuilder<T> {
    if (typeof expression !== "string" || expression.trim() === "") {
      throw new FourDValidationError("orderBy expression must be a non-empty string");
    }
    return this.derive({ orderBy: expression });
  }

  attributes(...names: string[]): QueryBuilder<T> {
    const clean = names.filter((name) => typeof name === "string" && name.length > 0);
    if (clean.length !== names.length) {
      throw new FourDValidationError("Attribute names must be non-empty strings");
    }
    return this.derive({ attributes: unique([...(this.state.attributes ?? []), ...clean]) });
  }

  aliases(...names: string[]): QueryBuilder<T> {
    return this.attributes(...names);
  }

  expand(...relations: string[]): QueryBuilder<T> {
    const clean = relations.filter((name) => typeof name === "string" && name.length > 0);
    if (clean.length !== relations.length) {
      throw new FourDValidationError("Relation names must be non-empty strings");
    }
    return this.derive({ expand: unique([...(this.state.expand ?? []), ...clean]) });
  }

  compute(...expressions: string[]): QueryBuilder<T> {
    const clean = expressions.filter((name) => typeof name === "string" && name.length > 0);
    if (clean.length !== expressions.length) {
      throw new FourDValidationError("Compute expressions must be non-empty strings");
    }
    return this.derive({ compute: unique([...(this.state.compute ?? []), ...clean]) });
  }

  distinct(enabled = true): QueryBuilder<T> {
    if (typeof enabled !== "boolean") throw new FourDValidationError("distinct must be a boolean");
    return this.derive({ distinct: enabled });
  }

  top(count: number): QueryBuilder<T> {
    return this.derive({ top: nonNegativeInteger(count, "top") });
  }

  skip(count: number): QueryBuilder<T> {
    return this.derive({ skip: nonNegativeInteger(count, "skip") });
  }

  limit(count: number): QueryBuilder<T> {
    return this.derive({ limit: nonNegativeInteger(count, "limit") });
  }

  timeout(seconds: number): QueryBuilder<T> {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new FourDValidationError("timeout must be a non-negative number of seconds");
    }
    return this.derive({ timeoutSeconds: seconds });
  }

  param(name: string, value: string | number | boolean): QueryBuilder<T> {
    if (!name) throw new FourDValidationError("Parameter name must not be empty");
    const key = name.startsWith("$") ? name : `$${name}`;
    return this.derive({ extra: { ...(this.state.extra ?? {}), [key]: value } });
  }

  /** Internal options used by DataClass when materialising the request. */
  options(): QueryOptions {
    return { ...this.state, ...(this.state.params ? { params: [...this.state.params] } : {}), ...(this.state.attributes ? { attributes: [...this.state.attributes] } : {}), ...(this.state.expand ? { expand: [...this.state.expand] } : {}), ...(this.state.compute ? { compute: [...this.state.compute] } : {}) };
  }

  async fetch(signal?: AbortSignal): Promise<Selection<T>> {
    return this.executor({ ...this.options(), ...(signal ? { signal } : {}) });
  }

  async first(signal?: AbortSignal): Promise<Entity<T> | null> {
    const selection = await this.executor({ ...this.options(), top: 1, ...(signal ? { signal } : {}) });
    return selection.entities[0] ?? null;
  }

  async *pages(options: { pageSize?: number } = {}): AsyncGenerator<Selection<T>, void, undefined> {
    const pageSize = options.pageSize === undefined ? undefined : nonNegativeInteger(options.pageSize, "pageSize");
    let skip = this.state.skip ?? 0;
    for (;;) {
      const selection = await this.executor({
        ...this.options(),
        ...(pageSize !== undefined ? { top: pageSize } : {}),
        skip,
      });
      if (selection.entities.length === 0) return;
      yield selection;
      if (selection.entities.length < (pageSize ?? (selection.sent || selection.entities.length))) return;
      skip += selection.entities.length;
    }
  }
}
