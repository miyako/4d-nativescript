import type { Entity, Selection } from "../types.js";

export interface SelectionInit<T extends object> {
  entities: Entity<T>[];
  count: number;
  sent: number;
  first: number;
  entityModel?: string;
  globalStamp?: number;
  entitySetId?: string;
  raw: unknown;
  refresh?: () => Promise<Selection<T>>;
  fetchPage?: (skip: number, top: number) => Promise<Selection<T>>;
  call?: <R>(name: string, args: readonly unknown[]) => Promise<R>;
  pageSize?: number;
}

function positivePageSize(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : 50;
}

/**
 * A collection of entities, optionally backed by a server entity set. Paging
 * uses the server-provided offset/count metadata rather than assuming that a
 * non-empty page is always a full page.
 */
export class FourDSelection<T extends object> implements Selection<T> {
  private items: Entity<T>[];
  private sentCount: number;
  private totalCount: number;
  private readonly refreshCallback?: () => Promise<Selection<T>>;
  private readonly pageSize: number;
  private exhausted = false;

  constructor(private readonly init: SelectionInit<T>) {
    this.items = [...init.entities];
    this.sentCount = init.sent;
    this.totalCount = init.count;
    this.refreshCallback = init.refresh;
    this.pageSize = positivePageSize(init.pageSize);
    if (init.entities.length === 0) this.exhausted = true;
  }

  get entities(): Entity<T>[] {
    return this.items;
  }

  get length(): number {
    return this.items.length;
  }

  get count(): number {
    return this.totalCount;
  }

  get sent(): number {
    return this.sentCount;
  }

  get first(): number {
    return this.init.first;
  }

  get entityModel(): string | undefined {
    return this.init.entityModel;
  }

  get globalStamp(): number | undefined {
    return this.init.globalStamp;
  }

  get entitySetId(): string | undefined {
    return this.init.entitySetId;
  }

  get raw(): unknown {
    return this.init.raw;
  }

  firstEntity(): Entity<T> | undefined {
    return this.items[0];
  }

  at(index: number): Entity<T> | undefined {
    if (!Number.isInteger(index) || index < 0) return undefined;
    return this.items[index];
  }

  async refresh(): Promise<Selection<T>> {
    if (!this.refreshCallback) return this;
    return this.refreshCallback();
  }

  async fetchNextPage(): Promise<Selection<T> | null> {
    if (this.exhausted || !this.init.fetchPage) return null;
    const nextSkip = this.init.first + this.items.length;
    if (this.totalCount > 0 && nextSkip >= this.totalCount) return null;
    const page = await this.init.fetchPage(nextSkip, this.pageSize);
    if (page.entities.length === 0) {
      this.exhausted = true;
      return null;
    }
    this.items = [...this.items, ...page.entities];
    this.sentCount += page.entities.length;
    if (page.count > 0) this.totalCount = page.count;
    if (page.entities.length < this.pageSize) this.exhausted = true;
    return page;
  }

  async *pages(): AsyncGenerator<Selection<T>, void, undefined> {
    let current: Selection<T> | null = this;
    while (current) {
      yield current;
      current = await this.fetchNextPage();
    }
  }

  async call<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
    if (!name) throw new Error("Selection function name is required");
    if (!this.init.call) {
      throw new Error("This selection is not connected to a server entity set");
    }
    return this.init.call<R>(name, args);
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Entity<T>, void, undefined> {
    let index = 0;
    for (;;) {
      while (index < this.items.length) {
        const entity = this.items[index];
        index += 1;
        if (entity) yield entity;
      }
      const page = await this.fetchNextPage();
      if (!page) return;
    }
  }
}
