# ADR 003: Offline transactions and idempotency

## Decision

Offline changes are written as optimistic cache rows and durable outbox rows in one SQLite transaction. Replay is ordered and stops at the first failure or conflict. A local create key is rewritten after the server returns its key, and later pending rows are re-read to use the new key.

Network/timeout failures on writes are recorded as `unknownOutcome` and never auto-replayed. Conflict resolution fetches the most recent stamp before a `clientWins` or `merge` write. Cache snapshots, tombstones and the sync cursor commit in one transaction.

## Consequences

The client avoids duplicate side effects at the cost of requiring an explicit recovery step after ambiguous writes. The server may still duplicate operations if it ignores idempotency keys or performs side effects in functions; applications must handle that.

## Deletion limitation

Full sync reconciliation deletes clean rows missing from a caller-supplied full snapshot. A record merely leaving a filtered query is not a deletion. `__GlobalStamp` and `__DeletedRecords` are accepted only through caller contracts because their presence is server-component dependent.
