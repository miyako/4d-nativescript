# ADR 005: Compatibility evidence

## Decision

Protocol claims require a ledger entry, an exact request/response fixture and a test that names it. Synthetic fixtures are labeled as such and can only support `provisional` status. A real 4D version/build, REST setting and platform are required before marking an entry `verified`.

## Consequences

The repository can demonstrate engineering progress with unit tests without overstating server compatibility. Promotion work is explicit and repeatable with the reference server.
