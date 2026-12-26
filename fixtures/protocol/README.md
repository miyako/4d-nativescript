# Protocol fixture corpus

These files are **hand-authored synthetic** request/response shapes used to document the contract exercised by the unit tests. They are not captures from a 4D Server. Every entry is therefore marked `provisional` or `unverified` in the [compatibility ledger](../../docs/protocol/compatibility.md).

When a reference 4D Server is available, capture the real request/response, replace the relevant file, record the 4D version/build and REST setting in the ledger, and add an integration test. Do not change a ledger entry to `verified` based on these files alone.
