# Queries, entities and functions

## Query options

`DataClass.list()` accepts `filter`, `params`, `attributes`, `orderBy`, `top`, `skip`, `expand`, `alias`, `compute`, `distinct` and other documented `QueryOptions`. The fluent builder is immutable:

```ts
const page = await client
  .dataClass<{ name: string }>("Customer")
  .query()
  .filter("active = :1", [true])
  .orderBy("name")
  .top(50)
  .skip(100)
  .fetch();
```

`$params` are serialized positionally as JSON. Numeric/computed placeholders are supported by the server; named `param()` values are sent as a JSON object. Filter syntax is passed through and is not parsed by the SDK.

`selection.count`, `sent`, `first` and `entities` are available. Use `selection.pages({ pageSize })` or a query `.pages()` for async iteration. `openEntitySet()` handles 4D's server-side entity-set lifecycle. Release uses the global endpoint `POST /rest/$entityset/$release` with the entity-set identifier in the request body; if that endpoint is not found, it falls back to the legacy GET form.

## Entity semantics

- `key` is `__KEY` as a string; `stamp` is `__STAMP` when supplied.
- Assigning a property marks that attribute dirty. `dirtyAttributes` and `isDirty(name)` report changes.
- `save()` sends only dirty attributes with the current `__KEY`/`__STAMP`, then replaces the entity from the server response. A new entity uses `create()`.
- `reload()` discards local changes for a new server snapshot.
- `delete()` sends the entity's current stamp.
- A stale stamp is surfaced as `FourDConflictError`; the local entity is not overwritten automatically.
- `toWire()` includes protocol metadata; `toJSON()` is the plain current data.

Relations marked as deferred require `fetchRelation(name)` or an explicit query `expand`. Related entities are not silently fetched.

## Functions

Functions are invoked by explicit scope:

```ts
await client.call("rebuildDashboard", 1, "today");              // datastore / root
await client.dataClass("Customer").call("recalculate");         // data class
await client.dataClass("Customer").callOn("42", "recalc", 10);  // entity
await client.singleton("Settings").call("reload");              // singleton
await entitySet.call("rank", 5);                                 // selection
```

Arguments are sent as a JSON positional array and a `{ result: ... }` envelope is unwrapped. Use `functionAllowlist` in production unless the server already enforces the same scope. The catalog does not let the SDK safely guess arbitrary `4D` function URLs.

## Uploads and binaries

`client.upload(source, options)` uses `POST /rest/$upload`; `client.download(uri)` returns bytes. Binary values are represented as base64 wire objects on the JSON path. Native file source and path helpers are exported by `nativescript-4d`. Uploads are provisional until verified against the target server version.

## Context forks

`client.fork({ scope, device })` produces an independent client view with merged context; auth and transport are shared. Use forks for request metadata and device context rather than for separate user accounts. Separate accounts should use separate client/session partitions.
