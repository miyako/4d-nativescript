import type { CoreRequester } from "../client/requester.js";
import { FourDError, isFourDError } from "../errors/errors.js";
import type { Entity, EntitySet, Selection } from "../types.js";

export interface EntitySetInit<T extends object> {
  id: string;
  dataClass: string;
  requester: CoreRequester;
  expiresAt?: number;
  selectionFactory: (raw: unknown, fallbackFirst: number) => Selection<T>;
  pageSize?: number;
}

/** A server-side cached entity selection with an explicit release operation. */
export class FourDEntitySet<T extends object> implements EntitySet<T> {
  readonly id: string;
  readonly dataClass: string;
  readonly expiresAt?: number;
  private readonly requester: CoreRequester;
  private readonly selectionFactory: (raw: unknown, fallbackFirst: number) => Selection<T>;
  private readonly pageSize: number;
  private released = false;

  constructor(init: EntitySetInit<T>) {
    this.id = init.id;
    this.dataClass = init.dataClass;
    this.requester = init.requester;
    this.expiresAt = init.expiresAt;
    this.selectionFactory = init.selectionFactory;
    this.pageSize = init.pageSize ?? init.requester.resolved.defaultPageSize;
  }

  private assertLive(): void {
    if (this.released) {
      throw new FourDError("not-found", "Entity set has been released", { operation: `entitySet:${this.id}` });
    }
  }

  private setKey(): string {
    const marker = "$entityset/";
    const index = this.id.indexOf(marker);
    return index >= 0 ? this.id.slice(index + marker.length) : this.id.replace(/^.*\$entityset\//, "");
  }

  async page(options: { top?: number; skip?: number; attributes?: string[]; expand?: string[]; signal?: AbortSignal } = {}): Promise<Selection<T>> {
    this.assertLive();
    const top = options.top ?? this.pageSize;
    if (!Number.isInteger(top) || top < 0) {
      throw new FourDError("validation", "entity-set page top must be a non-negative integer");
    }
    if (top > this.requester.resolved.maxPageSize) {
      throw new FourDError("validation", `top exceeds maxPageSize (${this.requester.resolved.maxPageSize})`);
    }
    if (options.skip !== undefined && (!Number.isInteger(options.skip) || options.skip < 0)) {
      throw new FourDError("validation", "entity-set page skip must be a non-negative integer");
    }
    const query: Record<string, string | number | boolean | undefined> = { $top: top };
    if (options.skip !== undefined) query.$skip = options.skip;
    if (options.attributes?.length) query.$attributes = options.attributes.join(",");
    if (options.expand?.length) query.$expand = options.expand.join(",");
    const url = this.requester.uri.withQuery(
      this.requester.uri.entitySet(this.dataClass, this.setKey()),
      query,
    );
    const response = await this.requester.request<unknown>("GET", url, {
      signal: options.signal,
      operation: `entitySet.page:${this.dataClass}:${this.setKey()}`,
    });
    return this.selectionFactory(response.data, options.skip ?? 0);
  }

  async refresh(): Promise<void> {
    this.assertLive();
    const url = this.requester.uri.withQuery(
      this.requester.uri.entitySet(this.dataClass, this.setKey()),
      { $top: 0 },
    );
    await this.requester.request("GET", url, { operation: `entitySet.refresh:${this.dataClass}:${this.setKey()}` });
  }

  async release(): Promise<void> {
    if (this.released) return;
    const operation = `entitySet.release:${this.dataClass}:${this.setKey()}`;
    try {
      await this.requester.request("POST", this.requester.uri.entitySetRelease(this.dataClass), {
        body: [this.setKey()],
        operation,
      });
    } catch (error) {
      if (!isFourDError(error) || error.kind !== "not-found") throw error;
      const legacyUrl = this.requester.uri.withQuery(
        this.requester.uri.entitySet(this.dataClass, this.setKey()),
        { $method: "release" },
      );
      await this.requester.request("GET", legacyUrl, { operation });
    }
    this.released = true;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Entity<T>, void, undefined> {
    let skip = 0;
    for (;;) {
      const page = await this.page({ skip, top: this.pageSize });
      if (page.entities.length === 0) return;
      for (const entity of page.entities) yield entity;
      if (page.entities.length < this.pageSize) return;
      skip += page.entities.length;
    }
  }
}
