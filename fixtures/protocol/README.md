# Protocol fixture corpus

The top-level JSON files are **hand-authored synthetic** request/response shapes used to document the contract exercised by unit tests. They are not captures from a 4D Server. Their ledger rows are `provisional` or `unverified` unless stated otherwise.

[verified-4d-21.2/captures.json](verified-4d-21.2/captures.json) is different: it records real, sanitized exchanges from the disposable reference project on 4D Server 21.0.2 build 21.100711. That evidence supports only the [ledger rows marked verified](../../docs/protocol/compatibility.md); it is not a general protocol specification.

To promote another feature, run the reference server, capture the real request/response (removing cookies and credentials), record the 4D version/build and REST setting, and extend the live test. Do not change a ledger entry to `verified` based on synthetic files alone.
